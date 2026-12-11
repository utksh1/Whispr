import Link from "next/link";
import { LandingNav } from "@/components/landing/LandingNav";
import { SafetyDemo } from "@/components/landing/SafetyDemo";
import { SealDemo } from "@/components/landing/SealDemo";
import { Icon } from "@/components/ui/Icon";

const REPO = "https://github.com/utksh1/Whispr";

const STEPS = [
  { title: "Keys are made here", text: "Your browser creates its own device keys, and they never leave it. Your account identity key moves only sealed: to a device you pair, or into your encrypted recovery file." },
  { title: "Sealed for every device", text: "Each message is padded, signed by your device and sealed separately to every device of the person you are writing to." },
  { title: "Held, then forgotten", text: "The server keeps ciphertext only until each device confirms it saved a copy. Anything not collected within 14 days expires." },
  { title: "History stays with you", text: "Conversations are stored encrypted on your devices. Pair a new one and you can send it an encrypted copy of your history." },
];

const WORKS = [
  "One-to-one messaging, end-to-end encrypted, with offline queueing",
  "Several devices per account, paired with a code, with history copy",
  "Encrypted photos, video and files up to 25 MB",
  "One-to-one voice and video calls",
  "Safety numbers and warnings when a contact’s key changes",
  "Background alerts that carry no message content",
  "Recovery file for your account identity",
  "Self-hosting with the reference deployment",
];

const NOT_YET = [
  { text: "Per-message forward secrecy (a ratchet). Prekey rotation gives only coarse forward secrecy today.", href: `${REPO}/issues/5` },
  { text: "An independent security review of the protocol and code." },
  { text: "Group conversations and native apps." },
  { text: "Hiding metadata. The server sees account IDs, timing and message sizes." },
];

function Hero() {
  return <section className="hero" aria-labelledby="hero-title">
    <div className="hero-copy">
      <p className="eyebrow"><span className="eyebrow-dot" aria-hidden="true" />Open source · End-to-end encrypted</p>
      <h1 id="hero-title" className="hero-title">Messages sealed <span className="serif">before</span> they leave.</h1>
      <p className="lede hero-lede">Whispr is a messenger for the browser. Every message, photo and call is encrypted on your device,
        separately for each device it goes to. The server passes on what it cannot read, then forgets it.</p>
      <div className="hero-actions">
        <Link className="btn btn-primary btn-lg" href="/app">Open Whispr<Icon name="arrow_right" className="btn-arrow" /></Link>
        <a className="btn btn-ghost btn-lg" href={REPO} rel="noreferrer" target="_blank"><Icon name="github" />Read the source</a>
      </div>
      <ul className="hero-facts" aria-label="At a glance">
        <li><Icon name="key" />HPKE, RFC 9180</li>
        <li><Icon name="devices" />Multi-device</li>
        <li><Icon name="github" />MIT licensed</li>
      </ul>
    </div>
    <div className="hero-demo">
      <p className="hero-demo-label mono">Try it: type a message</p>
      <SealDemo />
    </div>
  </section>;
}

function HowItWorks() {
  return <section id="how" className="landing-section how" aria-labelledby="how-title">
    <div className="how-intro">
      <p className="eyebrow">How it works</p>
      <h2 id="how-title" className="section-title">Four things happen <span className="serif">when you press send.</span></h2>
      <p className="lede">No message is stored in readable form anywhere but your devices. Here is the path it takes.</p>
    </div>
    <ol className="how-steps">{STEPS.map((step, index) => <li key={step.title} className="how-step reveal">
      <span className="how-index mono" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
      <h3>{step.title}</h3>
      <p>{step.text}</p>
    </li>)}</ol>
  </section>;
}

function Tile({ className = "", icon, title, children }) {
  return <article className={`tile reveal ${className}`}>
    {icon && <span className="feature-icon" aria-hidden="true"><Icon name={icon} /></span>}
    <h3>{title}</h3>
    {children}
  </article>;
}

function Features() {
  return <section id="features" className="landing-section" aria-labelledby="features-title">
    <div className="section-head">
      <p className="eyebrow">Features</p>
      <h2 id="features-title" className="section-title">Built for conversations <span className="serif">you’d rather keep.</span></h2>
    </div>
    <div className="bento">
      <Tile className="tile-wide tile-safety" icon="verified" title="Know it’s really them">
        <p>Compare a 60-digit safety number once, in person or over a channel you trust. If a contact’s key changes, Whispr blocks sending until you check with them.</p>
        <SafetyDemo />
      </Tile>
      <Tile icon="paperclip" title="Photos, video and files">
        <p>Up to 25 MB, encrypted before upload. Common photo formats are re-encoded to drop hidden location and camera details.</p>
      </Tile>
      <Tile icon="video" title="Voice and video calls">
        <p>One-to-one calls over WebRTC. Call setup is signed and sealed like any other message.</p>
      </Tile>
      <Tile icon="bell" title="Alerts that say nothing">
        <div className="push-sample" role="img" aria-label="A background alert reading: Whispr. You have new messages.">
          <span className="brand-mark" aria-hidden="true">w</span>
          <div><strong>Whispr</strong><p>You have new messages</p></div>
        </div>
        <p>That is the whole alert when Whispr is closed. Message text never goes to a push service.</p>
      </Tile>
      <Tile icon="devices" title="Add a device with a code">
        <p className="pairing-sample mono" aria-hidden="true">•••• •••• •••• ••••</p>
        <p>A new browser shows a 16-digit code. Approve it from a device you already use once the codes match.</p>
      </Tile>
      <Tile icon="key" title="A way back in">
        <p>An encrypted recovery file and a separate key restore your account identity if you lose every device.</p>
      </Tile>
      <Tile className="tile-source" icon="github" title="Open, end to end">
        <p>MIT licensed. Read the protocol design, run the tests, or host your own server with the reference deployment.</p>
        <a className="text-link" href={REPO} rel="noreferrer" target="_blank">github.com/utksh1/Whispr</a>
      </Tile>
    </div>
  </section>;
}

function Status() {
  return <section id="status" className="landing-section" aria-labelledby="status-title">
    <div className="section-head">
      <p className="eyebrow">Status</p>
      <h2 id="status-title" className="section-title">Honest about <span className="serif">where it is.</span></h2>
      <p className="lede">Whispr is under active development and not production-ready. Here is what works and what does not yet.</p>
    </div>
    <div className="status-grid">
      <div className="status-card reveal">
        <h3><Icon name="check" />Works today</h3>
        <ul>{WORKS.map(item => <li key={item}>{item}</li>)}</ul>
      </div>
      <div className="status-card is-pending reveal">
        <h3><Icon name="clock" />Not yet</h3>
        <ul>{NOT_YET.map(item => <li key={item.text}>{item.text}
          {item.href && <> <a className="text-link" href={item.href} rel="noreferrer" target="_blank">Issue #5</a></>}</li>)}</ul>
      </div>
    </div>
  </section>;
}

export default function Home() {
  return <div className="landing">
    <a className="skip-link" href="#main">Skip to content</a>
    <LandingNav />
    <main id="main">
      <Hero />
      <HowItWorks />
      <Features />
      <Status />
      <section className="cta-band grain" aria-labelledby="cta-title">
        <h2 id="cta-title" className="section-title">Start a conversation <span className="serif">that stays yours.</span></h2>
        <div className="hero-actions">
          <Link className="btn btn-primary btn-lg" href="/app">Open Whispr<Icon name="arrow_right" className="btn-arrow" /></Link>
          <a className="btn btn-ghost btn-lg" href={`${REPO}/blob/main/Docs/SYSTEM_DESIGN.md`} rel="noreferrer" target="_blank">Read the design</a>
        </div>
      </section>
    </main>
    <footer className="landing-footer">
      <span className="brand"><span className="brand-mark" aria-hidden="true">w</span>whispr<span className="brand-dot">.</span></span>
      <nav aria-label="Footer" className="landing-footer-links">
        <a href={REPO} rel="noreferrer" target="_blank">Source</a>
        <a href={`${REPO}/issues`} rel="noreferrer" target="_blank">Issues</a>
        <Link href="/app/help">Help</Link>
      </nav>
      <p className="muted">MIT License</p>
    </footer>
  </div>;
}
