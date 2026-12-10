"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { TopAppBar } from "@/components/ui/TopAppBar";
import { BottomNavBar } from "@/components/ui/BottomNavBar";
import { signOut } from "@/lib/whispr/api";

export default function DiscoverPage() {
  const router = useRouter();
  async function handleLogout() { await signOut(); router.replace("/app"); }
  return (
    <main className="workspace-page">
      <TopAppBar onLogout={handleLogout} />
      <section className="workspace-content">
        <div className="workspace-inner">
          <p className="workspace-kicker">EXPLORE / DISCOVER</p>
          <h1>Find your people.</h1>
          <p className="workspace-lede">Start with a name. Find someone in the directory and continue the conversation in messages.</p>
          <div className="workspace-empty">
            <span className="workspace-empty-mark" aria-hidden="true">↗</span>
            <div><h2>Explore the directory</h2><p>Public communities and channels aren’t available yet. You can find existing users in Contacts.</p><Link className="workspace-link" href="/app/contacts">Go to contacts <span aria-hidden="true">↗</span></Link></div>
          </div>
        </div>
      </section>
      <BottomNavBar />
    </main>
  );
}
