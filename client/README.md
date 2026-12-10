# Whispr client

The Next.js client supports Google sign-in, device enrollment and pairing, contact verification, encrypted text messaging, device revocation, identity recovery and read-only import of legacy conversations. Whispr is an experimental messenger. Its HPKE and signed-prekey protocol requires an independent review before use for sensitive conversations.

## Local setup

1. Configure and start the API and PostgreSQL using the [API README](../api/README.md). Set `WHISPR_WEB_ORIGIN` to the exact frontend origin, for example `http://127.0.0.1:3000`.
2. Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_WHISPR_API_ORIGIN` to the browser-accessible API origin, for example `http://127.0.0.1:8080`. Keep frontend and API on the same site for the session cookie. Production uses HTTPS and a real Google OAuth client configured only on the API server.
3. Run `npm install` and `npm run dev -- --hostname 127.0.0.1`. Open `http://127.0.0.1:3000` in a browser with Web Crypto, Web Locks and IndexedDB.

Messages are encrypted in IndexedDB and synchronized while the Messages screen is open. Delivery appears only after a recipient device acknowledges a durable write. Browser storage can be cleared or evicted. Pairing and identity recovery establish a new device without copying old history. To recover identity, create a recovery file in Security and store its random recovery key separately. Setting up a fresh device with both items preserves the account identity. Resetting without them replaces that identity and revokes the old devices.

## Import legacy history

Open **Security → Import an older conversation archive**. The importer supports JSON files up to 5 MiB with up to 200 conversations and 10,000 messages. Import runs in the browser. Messages appear under **Imported archives** in Messages.

- For an already decrypted export, use `{"format":"whispr.legacy-history.v1","conversations":[{"title":"Old contact","messages":[{"direction":"in","sentAt":1760000000,"body":"Hello"}]}]}`. Timestamps are Unix seconds.
- For a Supabase export, use `{"format":"whispr.legacy-supabase.v1","accountId":"<legacy account ID>","backup":{...},"keys":[...],"messages":[...]}`. Supply the user's `private_key_backups` row as `backup`, historical `user_keys` rows with `key_id` and `public_key` as `keys`, and that account's `messages` rows including sender and receiver IDs, usernames, key IDs, timestamp, nonce, ciphertext, salt and version. Enter the original backup password at import.
- An encrypted archive may also use `whispr.legacy-encrypted.v1` with the same backup and a `conversations` array. In this normalized format, messages contain `direction`, `sentAt`, `ciphertext`, `nonce`, `salt`, `version`, `senderPublicKey` and `receiverPublicKey`.

Wrong passwords, corrupted ciphertext and missing historical keys stop the import before it writes to history. Prepare account-scoped exports from an authorized legacy source. Imported conversations retain their original content in a separate archive. Legacy identities and live conversations do not merge into new accounts.

## Validation

Run `npm run lint`, `npm test`, and `npm run build`. The lightweight browser test expects a dev server at `http://127.0.0.1:3000` and mocks the account endpoints.

To exercise the full browser flow with the real API, signed local OIDC and disposable PostgreSQL, install the API and client dependencies, install Playwright Chromium, and run this from the repository root with Docker running.

```sh
cd api
WHISPR_BROWSER_DB=1 sh scripts/with-test-db.sh node --test ../client/browser-tests/messaging.browser.cjs
```

The disposable environment covers app and database behavior but uses the local OIDC provider. Verify a live Google OAuth client against a configured HTTPS staging environment before release.
