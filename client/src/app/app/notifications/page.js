"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { TopAppBar } from "@/components/ui/TopAppBar";
import { BottomNavBar } from "@/components/ui/BottomNavBar";
import { signOut } from "@/lib/whispr/api";

export default function NotificationsPage() {
  const router = useRouter();
  async function handleLogout() { await signOut(); router.replace("/app"); }
  return (
    <main className="workspace-page">
      <TopAppBar onLogout={handleLogout} />
      <section className="workspace-content">
        <div className="workspace-inner">
          <p className="workspace-kicker">YOUR SPACE / ACTIVITY</p>
          <h1>Activity</h1>
          <p className="workspace-lede">A place for updates from your Whispr account.</p>
          <div className="workspace-empty">
            <span className="workspace-empty-mark" aria-hidden="true">○</span>
            <div><h2>Notifications aren’t available yet</h2><p>There is no activity feed connected to this page. You can check your account and key information in Security.</p><Link className="workspace-link" href="/app/security">View security <span aria-hidden="true">↗</span></Link></div>
          </div>
        </div>
      </section>
      <BottomNavBar />
    </main>
  );
}
