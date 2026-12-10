"use client";

import Link from "next/link";
import { AccountShell } from "@/components/ui/AccountShell";

export default function SettingsPage() { return <AccountShell>{data => <><p className="workspace-kicker">YOUR SPACE / SETTINGS</p><h1>Account</h1><p className="workspace-lede">Your Whispr profile and account details.</p><div className="workspace-empty"><div><h2>{data.profile?.displayName || "Profile not set up"}</h2><p>{data.profile ? `@${data.profile.handle}` : "Complete your profile to get started."}</p><Link className="workspace-link" href={data.profile ? "/app/security" : "/app"}>{data.profile ? "View security" : "Set up profile"} ↗</Link></div></div></>}</AccountShell>; }
