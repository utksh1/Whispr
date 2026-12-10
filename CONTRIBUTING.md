# Contributing to Whispr

Start with the [root README](./README.md) and [Docs/SYSTEM_DESIGN.md](./Docs/SYSTEM_DESIGN.md). The design document is authoritative: if a change alters what it describes, update the document in the same PR.

## Repository layout

| Path | Role |
| --- | --- |
| `api/` | Node.js API (modular monolith), SQL migrations, tests, load driver, local mock OIDC provider |
| `client/` | Next.js web client. `client/src/lib/whispr/{encoding,keys,envelope}.js` are the protocol modules; the API's tests import them too, so a change there must pass both test suites |
| `deploy/` | Reference production deployment and runbook |
| `Docs/` | Design, scalability baseline, product docs |

To run everything locally without accounts or secrets, follow "Run it locally" in the [README](./README.md#run-it-locally).

## Non-negotiable engineering principles

1. **No plaintext or private keys on the server.** Private keys are non-extractable Web Crypto keys on the device. The account identity key leaves a device only when HPKE-sealed to a paired device the user has approved.
2. **Pending-only relay:** the server holds ciphertext only until the recipient device ACKs it or it expires. Nothing is reported as accepted before commit, and a recipient sends its ACK only after its local commit.
3. **Sign-in is not identity:** an OIDC login never certifies a device or replaces an identity key. Key changes are visible to contacts.
4. **Reviewed cryptography only:** use standard constructions (HPKE, ECDSA, AES-GCM) through Web Crypto or `@hpke/core`. Don't invent a ratchet; see [#5](https://github.com/utksh1/Whispr/issues/5).
5. **Idempotency everywhere:** sends, ACKs, retries and pairing must all be safe to repeat.
6. **Least privilege:** the runtime database role gets column-level grants for exactly what it uses, and `/readyz` checks them. Never log tokens, cookies, payloads or key material.

## Changing the protocol or schema

* **Signed statements:** these use canonical JSON (`api/test/vectors/canonical.json`). A new statement type gets a new `t` value and version, plus vectors and tamper tests in `api/test/protocol.test.js`.
* **Migrations:** add a new numbered file in `api/migrations/`. Never edit an applied migration, because they are checksum-checked. Make each migration transactional, grant runtime access explicitly, and add new grants to `REQUIRED_GRANTS` in `api/src/schema.js`.
* **Deploy compatibility:** migrations are forward-only, and an older image is unready against a newer schema. Keep schema changes small, and note in the PR whether they need the restore-based rollback described in `deploy/README.md` §6.

## Validation

```sh
cd api && npm test && npm run test:db && npm run test:integration      # needs Docker
cd client && npm test && npm run lint && npm run build
```

* **Mailbox or realtime changes:** also run the load regression (`scripts/with-test-db.sh node --no-warnings load/run.js --users 40 --messages 5 --offline 3`).
* **Negative tests:** add tests for anything security-relevant, such as cross-account access, revoked devices, replayed or duplicated envelopes, substituted keys, CSRF/origin checks and expiry races.

## Pull requests

Keep PRs small and focused. Include:

* What changes, what stays planned, and the threat-model impact.
* API, schema or protocol changes, and the steps to migrate.
* The test commands you ran and their results, plus anything you could not run.

## Security disclosures

Don't post exploitable details in public issues. Contact the maintainers privately. Never share credentials, private keys, real ciphertext or personal data in issues or PRs.
