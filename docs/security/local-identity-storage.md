# Local identity key storage

## Local persistence

The application stores serialized identity data in IndexedDB, not localStorage. Before persistence, the serialized identity is encrypted with AES-256-GCM using a randomly generated, non-extractable Web Crypto key. A fresh 96-bit IV is generated for each write. The ciphertext and CryptoKey are stored together in the account-scoped IndexedDB record.

This protects against casual inspection or export of browser storage where the stored CryptoKey remains non-extractable. It is an at-rest safeguard, not an XSS boundary: JavaScript executing in the application's origin can still ask Web Crypto to use the stored key. Preventing same-origin script execution remains essential.

## Existing installations

On first sign-in after this change, Whispr checks the encrypted IndexedDB record first. If it does not exist, it reads the prior account-scoped localStorage record (or the matching legacy identity record), imports the identity, writes the encrypted IndexedDB record, and only then removes the plaintext localStorage entry. If the encrypted write fails, the legacy entry is retained so the user does not lose access to their existing identity.

## Recovery and device migration

The existing password-encrypted identity backup remains the recovery mechanism for a new device. It uses the account password to encrypt the serialized keyring before it is uploaded. A new device restores that backup after successful authentication and persists the restored identity into its own encrypted IndexedDB store.

The IndexedDB wrapping key is device-local and is not uploaded. Do not copy the IndexedDB record to another device as a recovery method; use the password-encrypted backup instead.

## Logout and device removal

Normal logout intentionally retains the encrypted local identity so the same device can sign back in and continue decrypting prior conversations. This is not equivalent to removing a device. A dedicated device-removal action should delete the account's IndexedDB identity record and revoke or rotate the corresponding public key through the account key-management flow. That UI and server-side revocation workflow are not part of this change.

## Operational limitations

- IndexedDB and Web Crypto must be available; the app fails closed rather than writing private-key material back to plaintext localStorage.
- Browser storage clearing, private browsing policies, or device loss can remove the local record. Users should keep their password-encrypted recovery backup available.
- The local wrapping key is non-extractable, but a compromised same-origin script can still use it. This design does not claim protection against active XSS.
