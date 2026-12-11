"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";

const MAX_CHARS = 160;
const SEAL_DELAY_MS = 120;
const PREVIEW_CHARS = 220;
const INITIAL_TEXT = "See you at seven?";

/**
 * Loads the same HPKE suite the messenger uses (P-256 / HKDF-SHA256 / AES-256-GCM) and the same padding,
 * on demand, so the landing page stays light until someone interacts.
 */
async function loadCrypto() {
  const [hpke, encoding] = await Promise.all([import("@hpke/core"), import("@/lib/whispr/encoding")]);
  const suite = new hpke.CipherSuite({ kem: new hpke.DhkemP256HkdfSha256(), kdf: new hpke.HkdfSha256(), aead: new hpke.Aes256Gcm() });
  return { suite, ...encoding };
}

/** Seals `text` to the recipient key, optionally flips one ciphertext byte, then tries to open it. */
async function roundTrip(crypto, keyPair, text, tamper) {
  const { suite, pad, unpad, utf8, toB64u } = crypto;
  const padded = pad(utf8(text));
  const { enc, ct } = await suite.seal({ recipientPublicKey: keyPair.publicKey }, padded);
  const sealed = new Uint8Array(ct);
  if (tamper) sealed[Math.floor(sealed.length / 2)] ^= 1;
  let opened = null;
  try {
    opened = new TextDecoder().decode(unpad(new Uint8Array(await suite.open({ recipientKey: keyPair, enc }, sealed.buffer))));
  } catch {
    opened = null;
  }
  return { bytes: utf8(text).length, sealedBytes: sealed.length + enc.byteLength, cipher: toB64u(enc) + "." + toB64u(sealed), opened };
}

function Column({ step, title, children, tone }) {
  return <div className={`seal-col${tone ? ` is-${tone}` : ""}`}>
    <p className="seal-col-head"><span className="seal-step mono">{step}</span>{title}</p>
    {children}
  </div>;
}

/** A working, in-page demonstration of how one message is sealed and opened. Nothing leaves the tab. */
export function SealDemo() {
  const [text, setText] = useState(INITIAL_TEXT);
  const [isTampered, setIsTampered] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState("");
  const crypto = useRef(null);
  const keyPair = useRef(null);
  const latestRun = useRef(0);

  // Each run takes a number; only the newest run may show its result, so a slow earlier run never wins.
  const seal = useEffectEvent(async () => {
    const run = ++latestRun.current;
    try {
      crypto.current ??= await loadCrypto();
      keyPair.current ??= await crypto.current.suite.kem.generateKeyPair();
      const next = await roundTrip(crypto.current, keyPair.current, text, isTampered);
      if (run !== latestRun.current) return;
      setResult(next);
      setFailure("");
    } catch {
      if (run === latestRun.current) setFailure("This browser could not run the demo. It needs Web Crypto, available on https pages and localhost.");
    }
  });

  useEffect(() => {
    const timer = setTimeout(seal, SEAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, isTampered, generation]);

  function newKeys() {
    keyPair.current = null;
    setGeneration(value => value + 1);
  }

  const preview = result ? result.cipher.slice(0, PREVIEW_CHARS) + (result.cipher.length > PREVIEW_CHARS ? "…" : "") : "";
  return <div className="seal-demo card">
    <div className="seal-grid">
      <Column step="01" title="On your device">
        <label className="sr-only" htmlFor="seal-input">Message to seal</label>
        <textarea id="seal-input" className="seal-input" value={text} maxLength={MAX_CHARS} rows={3} spellCheck={false}
          onChange={event => setText(event.target.value)} />
        <p className="seal-meta mono">{result ? `${result.bytes} bytes of text` : "…"}</p>
      </Column>
      <Column step="02" title="What the server holds" tone="cipher">
        <p className="seal-cipher mono" aria-label="Sealed message (ciphertext)">{preview || "Sealing…"}</p>
        <p className="seal-meta mono">{result ? `${result.sealedBytes} bytes, padded to hide length` : "…"}</p>
      </Column>
      <Column step="03" title="On their device" tone={result && result.opened === null ? "danger" : "open"}>
        <p className="seal-opened" aria-live="polite">{!result ? "…" : result.opened !== null ? (result.opened || " ")
          : <><Icon name="shield_alert" /> Refused: the ciphertext was altered, so it does not open.</>}</p>
        <p className="seal-meta mono">{!result ? "…" : result.opened !== null ? "Opened with their private key" : "AES-GCM authentication failed"}</p>
      </Column>
    </div>
    <div className="seal-foot">
      <p className="seal-note"><Icon name="lock" /> Runs in this tab with a throwaway key pair and Whispr’s cipher suite:
        HPKE (RFC 9180) with P-256, HKDF-SHA256 and AES-256-GCM. Nothing is sent anywhere.</p>
      <div className="seal-actions">
        <label className="check"><input type="checkbox" checked={isTampered} onChange={event => setIsTampered(event.target.checked)} />
          Change one byte in transit</label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={newKeys}><Icon name="refresh" />New key pair</button>
      </div>
    </div>
    {failure && <p className="notice notice-warning" role="status"><Icon name="alert" />{failure}</p>}
  </div>;
}
