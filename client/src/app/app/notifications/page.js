"use client";

import { ActivityFeed } from "@/components/account/ActivityFeed";
import { AccountShell } from "@/components/ui/AccountShell";
import { RequireActiveDevice } from "@/components/ui/DeviceGate";

export default function ActivityPage() {
  return <AccountShell>{(data, refresh) => <>
    <p className="workspace-kicker">YOUR SPACE / ACTIVITY</p>
    <h1>Activity</h1>
    <p className="workspace-lede">Things that need your attention on this account and this browser.</p>
    <RequireActiveDevice data={data} refresh={refresh}>{state => <ActivityFeed vault={state.vault} />}</RequireActiveDevice>
  </>}</AccountShell>;
}
