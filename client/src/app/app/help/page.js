"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { TopAppBar } from "@/components/ui/TopAppBar";
import { BottomNavBar } from "@/components/ui/BottomNavBar";
import { signOut } from "@/lib/whispr/api";

const FAQS = [
  { q: "Can I send messages yet?", a: "Set up this browser, search for a contact by handle and open a conversation. History stays on this browser." },
  { q: "What happened to my previous conversations?", a: "You can import a conversation archive from Security. Imported conversations stay on this browser and are read only." },
  { q: "Is Whispr ready for sensitive conversations?", a: "No. Whispr is under active development and is not production-ready. Its messaging protocol has not been independently reviewed." },
  { q: "How do I sign in?", a: "Whispr uses Google sign-in through the Whispr API. Sign-in and device identity are separate steps." },
];

export default function HelpPage() {
  const router = useRouter();
  async function handleLogout() { await signOut(); router.replace("/app"); }
  return (
    <main className="workspace-page">
      <TopAppBar onLogout={handleLogout} />
      <section className="workspace-content"><div className="workspace-inner">
        <p className="workspace-kicker">YOUR SPACE / HELP</p><h1>Good to know.</h1>
        <p className="workspace-lede">A few useful details about conversations, keys and the current state of Whispr.</p>
        <div className="faq-list">{FAQS.map((faq, index) => <details key={faq.q}><summary><span className="faq-number">0{index + 1}</span><span>{faq.q}</span><span className="faq-plus" aria-hidden="true">+</span></summary><p>{faq.a}</p></details>)}</div>
        <p className="workspace-note">For account key information, visit <Link href="/app/security">Security settings ↗</Link></p>
      </div></section>
      <BottomNavBar />
    </main>
  );
}
