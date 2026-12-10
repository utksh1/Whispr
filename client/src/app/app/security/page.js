"use client";

import Link from "next/link";
import { AccountShell } from "@/components/ui/AccountShell";
import { DeviceGate, DeviceSettings } from "@/components/ui/DeviceGate";

export default function SecurityPage() {
  return <AccountShell>{(data, refresh) => <>
    <p className="workspace-kicker">YOUR SPACE / SECURITY</p>
    <h1>Device security</h1>
    <p className="workspace-lede">Manage trusted devices, recovery and imported conversations.</p>
    {data.profile ? <DeviceGate key={data.account.id + (data.device?.id || "")} data={data} refresh={refresh}>
      {state => <DeviceSettings data={data} refresh={refresh} state={state} />}
    </DeviceGate> : <Link className="workspace-link" href="/app">Set up your profile</Link>}
  </>}</AccountShell>;
}
