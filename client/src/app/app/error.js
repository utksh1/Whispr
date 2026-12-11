"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/Page";

/** Route error boundary for the signed-in app. Local keys and history are not touched by a render error. */
export default function AppError({ unstable_retry }) {
  return <div className="stage">
    <EmptyState level={1} icon="alert" tone="danger" role="alert" title="Whispr hit an unexpected error."
      action={<>
        <button type="button" className="btn btn-primary" onClick={() => unstable_retry()}><Icon name="refresh" />Try again</button>
        <Link className="btn btn-ghost" href="/app/help">Help</Link>
      </>}>
      <p>Your keys and saved messages stay on this browser. Try again, or reload the page.</p>
    </EmptyState>
  </div>;
}
