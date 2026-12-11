import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { PageHeader, PageSection } from "@/components/ui/Page";

export const metadata = { title: "Help" };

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

const SHORTCUTS = [
  { keys: ["⌘", "K"], alt: "Ctrl K", label: "Search pages, contacts and actions" },
  { keys: ["Enter"], label: "Send a message" },
  { keys: ["Shift", "Enter"], label: "New line in a message" },
  { keys: ["Esc"], label: "Close a dialog or menu" },
];

export default function HelpPage() {
  return <>
    <PageHeader eyebrow="Help" title="Good to" accent="know."
      lede="How conversations, keys and devices work in Whispr today, including what it does not do yet." />

    <PageSection id="faq-heading" title="Questions">
      <div className="faq-list">{FAQS.map((faq, index) => <details key={faq.q} className="faq">
        <summary>
          <span className="faq-number mono" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
          <span className="faq-question">{faq.q}</span>
          <span className="faq-toggle" aria-hidden="true"><Icon name="chevron_right" /></span>
        </summary>
        <p>{faq.a}</p>
      </details>)}</div>
    </PageSection>

    <PageSection id="shortcuts-heading" title="Keyboard shortcuts">
      <ul className="row-list shortcut-list">{SHORTCUTS.map(item => <li key={item.label} className="row">
        <span className="row-main">{item.label}</span>
        <span className="shortcut-keys">{item.keys.map(key => <kbd key={key}>{key}</kbd>)}
          {item.alt && <span className="muted"> or {item.alt}</span>}</span>
      </li>)}</ul>
    </PageSection>

    <p className="muted help-footer">Manage devices and recovery in <Link className="text-link" href="/app/security">Security</Link>.
      Found a problem? <a className="text-link" href="https://github.com/utksh1/Whispr/issues" rel="noreferrer" target="_blank">Open an issue on GitHub</a>.</p>
  </>;
}
