"use client";

import { ActivityFeed } from "@/components/account/ActivityFeed";
import { AccountShell } from "@/components/ui/AccountShell";
import { RequireActiveDevice } from "@/components/ui/DeviceGate";
import { PageHeader } from "@/components/ui/Page";

export default function ActivityPage() {
  return <AccountShell>{(data, refresh) => <>
    <PageHeader eyebrow="Activity" title="What needs" accent="you."
      lede="Device requests, unsent messages and unread conversations, gathered from this account and this browser." />
    <RequireActiveDevice data={data} refresh={refresh}>{state => <ActivityFeed vault={state.vault} />}</RequireActiveDevice>
  </>}</AccountShell>;
}
