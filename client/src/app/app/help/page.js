"use client";

import Link from "next/link";
import { WorkspaceFrame } from "@/components/ui/WorkspaceFrame";

const FAQS = [
  { q: "How do I start a conversation?", a: "Set up this browser, open Contacts and search for the other person’s handle. Choose Message to open the conversation." },
  { q: "What do Queued, Sent and Delivered mean?", a: "Queued messages are saved on this browser and wait for a connection. Sent means the server accepted the encrypted message. Delivered means at least one of the recipient’s devices downloaded it. Undelivered messages expire after 14 days." },
  { q: "Why should I compare safety numbers?", a: "The safety number is derived from both accounts’ identity keys. If it matches on both screens, nobody has swapped in a different key. Compare it in person or over a channel you already trust, then choose Numbers match." },
  { q: "Why is sending blocked for a contact?", a: "The contact’s account identity changed. That happens when they reset their identity, or if someone is impersonating them. Check with them, then accept the new identity from the conversation." },
  { q: "Where is my history stored?", a: "On each of your devices, encrypted in the browser. The server only holds encrypted messages until your devices download them. Deleting a conversation removes it from this browser only." },
  { q: "How do I use Whispr on another device?", a: "Sign in on the new device and choose Pair with another device. Then open Security on a device you already use and enter the code shown on the new one." },
  { q: "What happened to my previous conversations?", a: "You can import an older conversation archive from Security. Imported conversations stay on this browser and are read only." },
  { q: "Is Whispr ready for sensitive conversations?", a: "No. Whispr is under active development. Its messaging protocol has not been independently reviewed." },
];

export default function HelpPage() {
  return <WorkspaceFrame>
    <p className="workspace-kicker">YOUR SPACE / HELP</p>
    <h1>Good to know.</h1>
    <p className="workspace-lede">How conversations, keys and devices work in Whispr today.</p>
    <div className="faq-list">{FAQS.map((faq, index) => <details key={faq.q}>
      <summary><span className="faq-number">{String(index + 1).padStart(2, "0")}</span><span>{faq.q}</span><span className="faq-plus" aria-hidden="true">+</span></summary>
      <p>{faq.a}</p>
    </details>)}</div>
    <p className="workspace-note">Manage devices and recovery in <Link href="/app/security">Security ↗</Link></p>
  </WorkspaceFrame>;
}
