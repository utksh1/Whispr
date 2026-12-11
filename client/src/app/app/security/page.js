"use client";

import Link from "next/link";
import { DeviceSettings } from "@/components/account/DeviceSettings";
import { AccountShell } from "@/components/ui/AccountShell";
import { DeviceGate } from "@/components/ui/DeviceGate";
import { Icon } from "@/components/ui/Icon";
import { EmptyState, PageHeader } from "@/components/ui/Page";

export default function SecurityPage() {
  return <AccountShell>{(data, refresh) => <>
    <PageHeader eyebrow="Security" title="Devices &" accent="recovery."
      lede="Approve new browsers, revoke old ones, keep a way back in, and bring older conversations with you." />
    {data.profile ? <DeviceGate key={data.account.id + (data.device?.id || "")} data={data} refresh={refresh}>
      {state => <DeviceSettings data={data} refresh={refresh} state={state} />}
    </DeviceGate> : <EmptyState icon="person" title="Finish your profile first"
      action={<Link className="btn btn-primary" href="/app">Set up your profile<Icon name="arrow_right" className="btn-arrow" /></Link>}>
      <p>Devices and recovery are tied to your profile’s identity key.</p>
    </EmptyState>}
  </>}</AccountShell>;
}
