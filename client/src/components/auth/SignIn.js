"use client";

import Link from "next/link";
import { CipherText } from "@/components/brand/CipherText";
import { Icon } from "@/components/ui/Icon";
import { startGoogleSignIn } from "@/lib/whispr/api";

const PROMISES = [
  { icon: "lock", text: "Encrypted in your browser before it is sent" },
  { icon: "devices", text: "History kept on your devices, not on a server" },
  { icon: "verified", text: "Safety numbers to check who you are talking to" },
];

/**
 * The signed-out screen: what Whispr is on one side, a single sign-in action on the other.
 * `status` "error" means the API could not be reached; `onRetry` checks again.
 */
export function SignIn({ status, onRetry }) {
  return <main className="signin">
    <section className="signin-story grain" aria-labelledby="signin-title">
      <Link href="/" className="brand signin-brand"><span className="brand-mark" aria-hidden="true">w</span>whispr<span className="brand-dot">.</span></Link>
      <div className="signin-copy">
        <p className="eyebrow"><span className="eyebrow-dot" />A quieter kind of connection</p>
        <h1 id="signin-title" className="signin-title">Make space for <span className="serif">conversation.</span></h1>
        <ul className="signin-promises">
          {PROMISES.map(item => <li key={item.text}><Icon name={item.icon} />{item.text}</li>)}
        </ul>
      </div>
      <figure className="signin-seal">
        <div className="signin-bubble is-cipher" aria-hidden="true"><span className="mono">BH7q-9xKfL2vR0cW_aZt4mPj…</span></div>
        <div className="signin-bubble is-plain"><CipherText text="See you at seven?" duration={1200} delay={500} /></div>
        <figcaption>Sealed on your device. Opened only on theirs.</figcaption>
      </figure>
    </section>

    <section className="signin-panel" aria-labelledby="signin-panel-title">
      <div className="signin-card">
        <p className="eyebrow">Your space</p>
        <h2 id="signin-panel-title">Welcome in.</h2>
        <p className="signin-lede">Sign in with Google to open Whispr. Google confirms it is you; your messages and keys stay between your devices.</p>
        {status === "error" ? <div className="signin-error">
          <p role="alert" className="notice notice-danger"><Icon name="alert" />Whispr couldn’t reach its server. Check your connection, or try again shortly.</p>
          <button type="button" className="btn btn-secondary btn-lg btn-block" onClick={() => onRetry()}><Icon name="refresh" />Try again</button>
        </div> : <button type="button" className="btn btn-primary btn-lg btn-block signin-google" onClick={startGoogleSignIn}>
          Continue with Google <Icon name="arrow_right" className="btn-arrow" />
        </button>}
        <p className="signin-note"><Icon name="alert" />Whispr is under active development and is not production-ready. Its protocol has not been independently reviewed.</p>
        <p className="signin-links"><Link className="text-link" href="/">What is Whispr?</Link><span aria-hidden="true">·</span>
          <a className="text-link" href="https://github.com/utksh1/Whispr" rel="noreferrer">Source code</a></p>
      </div>
    </section>
  </main>;
}
