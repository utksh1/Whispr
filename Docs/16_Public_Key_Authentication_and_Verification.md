# Public-key authentication and contact verification

## Status

Proposed design for issue #4. This document does not claim that the current key exchange is authenticated.

## Current behavior and threat

Whispr currently publishes an ECDH P-256 public key through the Supabase profile/key directory. Clients retrieve that key and derive an encryption key with ECDH and HKDF. The ECDH operation protects message confidentiality only if the retrieved public key belongs to the intended recipient.

A directory operator, compromised account, or attacker able to alter the key record can substitute a different public key. The sender then encrypts to the substituted key. HTTPS and Supabase authentication protect transport and access to the directory; they do not independently prove that a particular ECDH key is controlled by the intended contact.

## Required protocol

The implementation should use a separate signing key, not reuse an ECDH key for signatures.

1. Each account/device creates a signing key pair (ECDSA P-256 / SHA-256 is available in Web Crypto) independently of its ECDH encryption key pair.
2. A canonical, versioned key bundle contains the account ID, device ID, ECDH key ID, ECDH public key, signing public key, protocol version, monotonically increasing key revision for that account/device, creation time, and optional expiry. The protocol version does not serve as a key revision.
3. The device signs the exact canonical bundle bytes. The server stores the bundle, signature, and signing-key identifier. Clients reject malformed bundles, invalid signatures, mismatched account/device identifiers, and expired or revoked keys.
4. The first-use signing-key fingerprint is displayed as a safety number / QR code. Users can compare it through an independent channel. Until verified, the UI must label the contact as unverified and clearly explain the trust-on-first-use limitation.
5. Once a signing key has been pinned for a contact/device, a different signing key or an unexpected ECDH key change must trigger a blocking warning. Do not silently replace the pinned key. Re-verification is an explicit user action.
6. Key rotation is signed by the previously trusted signing key. If the previous signing key is unavailable, require out-of-band re-verification rather than silently trusting the new key.
7. Device removal/revocation requires an authenticated record bound to the account, device and revision. Reuse the trusted identity established for that device or an explicitly verified account-level revocation authority; the directory alone is not the authority.
8. Before establishing or extending a sending session, require a recent, independently authenticated device-status response with a bounded validity period. The status authority must not share the key directory’s write trust boundary; verify the account, device, revision and expiry. If status is unavailable or stale, queue locally without encrypting to that device. An invalid or revoked status blocks sending. A directory signature alone cannot prove the latest revocation was delivered.
9. For new sends, compare each bundle with the highest accepted revision and terminal revocation state persisted locally for the account/device. A lower revision or a different bundle at the same revision is not current. Keep historical keys for decryption only. A fresh device has no local revision history, so it must not claim rollback protection until trust and state are established again.

## Trust model

A signature proves that a bundle was authorized by the holder of a signing private key. It does not prove that the signing key belongs to the human/account the user intended to contact on first use. That binding comes from an independent verification step (fingerprint comparison or QR scan), or from a separately trusted identity provider. A database field such as `verified=true` is not proof by itself.

Trust-on-first-use can detect subsequent key changes but cannot detect an attacker who controls the directory during the first contact. The UI must communicate this limitation.

## Data model and migration

The key directory needs explicit fields for device ID, signing public key, signed bundle, signature, protocol version, creation/expiry, and revocation. Existing unsigned key rows must remain marked legacy/unverified. Do not automatically mark existing contacts verified during migration.

The migration should preserve historical keys needed to decrypt old messages. For the production rollout, default to blocking new sends until the contact/device is verified; changing to acknowledged first-use sends requires an explicit product decision and separate verification.

## Client behavior

- Show an unverified state for first contact.
- Show a stable fingerprint derived from the signing public key and canonical bundle identity.
- Offer QR display and QR scan / manual fingerprint comparison.
- Persist verified fingerprints locally, scoped to the authenticated account and contact/device.
- On any mismatch, stop sending to the changed key until the user explicitly re-verifies.
- Bind both the sender and recipient ECDH key IDs, their device IDs, and protocol version to authenticated message metadata. Historical decryption selects exactly those two key versions rather than substituting a newer key.

## Security tests

- Valid signed bundle is accepted.
- Modified ECDH public key, account ID, device ID, version, or expiry invalidates the signature.
- Wrong signing key is rejected.
- Unknown first-use key is displayed as unverified, not trusted.
- A pinned key changing is blocked and surfaced.
- A valid, explicitly approved rotation is accepted.
- Revoked keys cannot be selected for new messages.
- A previously accepted signed bundle cannot roll back an established revision; a same-revision mismatch is rejected, including after restart.
- Fresh-device recovery does not silently inherit verified status or claim rollback protection.
- Stale/unavailable device-status proof queues a send locally; a revoked status blocks it even if the key bundle still verifies.
- Messages on either side of a sender or recipient rotation resolve the correct historical pair.
- Legacy unsigned keys remain decrypt-only / visibly unverified during migration.

## Rollout

This is a protocol and UX change spanning schema, key generation/storage, directory APIs, contact UI, and message sending. It should ship in coordinated stages: schema and bundle APIs; signing and validation; fingerprint verification UX; rotation/revocation; then enforcement for new messages. Do not enable strict enforcement until clients can publish and verify signed bundles, otherwise users on older clients may be locked out.
