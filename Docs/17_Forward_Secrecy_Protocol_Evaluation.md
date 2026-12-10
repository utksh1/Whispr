# Forward secrecy and post-compromise recovery protocol evaluation

## Status

Evaluation for issue #5, which **stays open**. The current design ([SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) §5) seals each message with HPKE (RFC 9180, DHKEM P-256) to the recipient device's **signed, rotating prekey**. The sender signs every envelope with its device key.

## Current gap

Each envelope uses a fresh ephemeral sender key, so compromising a *sender* reveals nothing about past messages. Recipient keys are a different matter. Prekeys rotate every 7 days and their private keys are deleted 21 days after rotation. That gives **coarse** forward secrecy: a device compromise exposes recorded ciphertext from roughly the last 3–4 weeks, not just the current message. There is no per-message ratchet, so there is no post-compromise recovery until the next prekey rotation. This document evaluates how to close that gap.

## Requirements

- Asynchronous session setup for offline recipients (authenticated identity keys, signed prekeys and one-time prekeys or a reviewed equivalent).
- Forward secrecy through ephemeral/ratcheting message keys and deletion of superseded secrets.
- Post-compromise recovery after fresh uncompromised entropy is incorporated into a session.
- Authentication of peer/device identity, with a separate fingerprint verification and key-change policy (see issue #4).
- Out-of-order and replay handling, bounded skipped-message keys, duplicate delivery handling, and explicit session reset behavior.
- Multiple devices per account, device enrollment/revocation, and per-device session fanout.
- Atomic persistence of message state and ratchet state, including crash recovery and multi-tab coordination.
- Offline mailbox delivery and retry semantics that do not roll back or reuse ratchet state.
- Versioned backups/recovery that do not silently clone an active ratchet session onto multiple devices.

## Candidate: Signal Protocol / libsignal

The upstream Signal libsignal repository documents a TypeScript library and a Rust implementation of the Signal Protocol, including Double Ratchet. However, the upstream README explicitly says use outside Signal is unsupported and APIs/implementations may change without notice. The published @signalapp/libsignal-client NPM package is intended for Signal's own use and is a Node native addon with platform-specific prebuilt binaries; the repository documents Node build tooling, not a supported browser runtime.

Sources:
- https://github.com/signalapp/libsignal
- https://www.npmjs.com/package/@signalapp/libsignal-client

**Implication:** do not add @signalapp/libsignal-client directly to this browser-only Next.js client and assume it works in browsers. The current app encrypts in browser Web Crypto. A Node-only native addon would require moving encryption to a trusted local native client or creating/maintaining a browser/WASM port, each with major architectural and security implications.

The package is licensed AGPL-3.0-only. Whispr must review license compatibility and distribution obligations before adopting it. A package being public on npm is not evidence of browser support, independent audit, or suitability for this product.

## Alternatives to evaluate

1. Adopt a supported browser/WASM implementation of a reviewed asynchronous ratcheting protocol. Require an actively maintained upstream, explicit browser support, independent security review, published test vectors, multi-device semantics, and a license compatible with Whispr. Do not select a library solely because its API resembles libsignal.
2. Move the product to a native desktop/mobile client using platform-compatible bindings only after verifying the project's third-party support, version policy, maintenance ownership, distribution and licensing. Upstream libsignal platform compatibility does not imply a support commitment to Whispr. This is a product/platform change and cannot be treated as a drop-in dependency for the current browser client.
3. Use a reviewed MLS implementation if group messaging becomes a requirement. MLS is not automatically a drop-in replacement for the current one-to-one message model; confirm browser support, interoperability, device semantics, and operational complexity before selecting it.

No custom Double Ratchet or home-grown prekey protocol should be implemented as a shortcut.

## Recommended direction

Keep the current browser-first product, but make protocol selection a release gate rather than selecting an unsupported package. First run a time-boxed library evaluation for a maintained browser-compatible implementation with independent review evidence and test vectors. If no candidate meets the requirements, leave #5 open and explicitly decide whether to fund a maintained WASM/native client architecture rather than shipping a custom ratchet.

Do not claim forward secrecy until the selected implementation has passed protocol test vectors, adversarial session tests, and independent cryptographic review.

## Migration plan

1. Freeze and version the current p256-hkdf-aes-gcm-v2 format as legacy decrypt-only.
2. Define device identity and authenticated key bundle contracts in coordination with issue #4.
3. Prototype the selected protocol behind a new versioned crypto adapter; never mix legacy and ratcheted state in the same session record.
4. Implement prekey publication/consumption and per-device session establishment with atomic server transactions.
5. Persist ratchet state and message/outbox changes atomically in protected local storage; serialize concurrent writers across tabs.
6. Test offline prekey use, one-time-prekey exhaustion, replay, out-of-order delivery, duplicate mailbox delivery, crash between state commit and ACK, device revocation, restore, and session reset.
7. Run published vectors and independent review before enabling new sessions.
8. Retain legacy decrypt support for existing messages; do not attempt to convert old static-ECDH ciphertext into ratcheted sessions.

## Required security tests

- Published protocol test vectors pass without modification.
- Captured old ciphertext is not decryptable after compromise of the current session state, within the protocol's stated guarantees.
- A fresh uncompromised ratchet step restores confidentiality after a simulated state compromise, within the protocol's stated guarantees.
- Replays and duplicate delivery do not cause key reuse or inconsistent state.
- Out-of-order messages are accepted only within bounded protocol limits.
- Crashes at every persistence/ACK boundary recover without skipped or reused message keys.
- A revoked device cannot fetch new prekeys or pending envelopes.
- A backup restore cannot silently fork one active ratchet state across devices.
- Legacy messages remain decryptable with the legacy keyring.