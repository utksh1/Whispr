# Legacy Supabase: inventory and decommissioning runbook

Issue [#41](https://github.com/utksh1/Whispr/issues/41). The repository no longer contains or calls Supabase. **The hosted Supabase project, its data and its credentials have not been touched.** Deleting them is a separate decision that the project owner must approve (§5).

## 1. Decision: clean break, optional read-only archive

The new system does not take over legacy accounts or keys:

* Legacy Supabase users sign in again with Google and register a new device identity.
* Old P-256 keys never become Whispr device identities. They were exported to browser storage and backed up under the login password, so they cannot meet the new key model (SYSTEM_DESIGN.md §4).
* Contacts see a new identity and verify it as they would for any new contact.

| Data | Moves? | How |
|---|---|---|
| Accounts, handles, display names | No | Users sign in with Google and choose a handle again. Accounts are never linked by email. |
| Public keys (`user_keys`, profile keys) | No | They are replaced by new device certificates. |
| Ciphertext history (`messages`) | **Optional, per user, read-only** | The account owner exports their own rows, and the client's archive importer (`client/src/lib/whispr/legacy.js`) opens them locally. |
| Password-encrypted key backups (`private_key_backups`) | **Optional, per user** | Exported with the archive and decrypted in the browser with the *old* login password, only to read that archive. |
| Plaintext, private keys | **Never** | The server never had them, and the migration never creates them. |

The archive import runs entirely in the browser. It never contacts the legacy deployment and never uploads anything. Imported conversations stay read-only and separate from new contacts.

## 2. Inventory: removed from the repository

* **Code:**
  * `server/`: the Express demo API, its JWT issuer and `server/supabase/`, including the SQL migrations `2026041807…` through `20261203155900_add_profile_public_key_compat.sql`.
  * `client/src/lib/{supabase,supabase-chat,supabase-admin}.js`.
  * `client/src/app/{api/admin,admin,demo}` and the Supabase client tests.
* **Dependencies:** `@supabase/supabase-js`.
* **Environment keys:**
  * `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_PROJECT_REF`
  * `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ENABLE_DEMO_SURFACE`
  * The server-side service-role key used by the admin route.
* **CI:** `.github/workflows/legacy-database.yml` and `identity-browser.yml`, plus the Supabase placeholders in `ci.yml`.
* **Docs:** `Docs/10_Supabase_Setup.md` and the Supabase-era architecture, migration and hosting documents. All of them remain in git history.

The legacy SQL stays readable in git history at the last commit before removal: `git show 4ca1ea4:server/supabase/migrations/<file>`.

## 3. Inventory: outside the repository (owner to confirm)

The repository cannot see these. Check each one, record the result, and change nothing yet.

| Where | Item | Action before §5 |
|---|---|---|
| Supabase dashboard | The project: Auth users, tables `profiles`, `user_keys`, `conversations`, `messages`, `private_key_backups`, Realtime, any Storage buckets | Record row counts; take a full backup |
| Supabase → Auth → Providers | Google provider and its redirect URL `https://<ref>.supabase.co/auth/v1/callback` | Leave enabled until the export window closes |
| Google Cloud Console | The OAuth client used by Supabase (redirect URI above) | Create a **new** client for Whispr (`deploy/README.md` §2); don't reuse this one |
| Vercel project | `NEXT_PUBLIC_SUPABASE_*`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ENABLE_DEMO_SURFACE` env vars; any `SUPABASE_SERVICE_ROLE_KEY` | Remove from the **new** deployment only; the current production deployment keeps them until cutover |
| GitHub repository secrets | Any `SUPABASE_*` secrets | List them; they are unused by any workflow now |
| Local machines | `client/.env.local`, `server/.env` | Delete locally after cutover |

## 4. Cutover steps

1. **Pre-cutover:** deploy the new stack to staging (`deploy/README.md`). Run two-user messaging, pairing, revocation and a restore drill there.
2. **Announce:** tell users the date, that they will create a new identity, and how to export their old history. Keep the old app available for at least 30 days.
3. **Freeze:** make the legacy project read-only. Disable sign-ups, and revoke write policies or set the app to a read-only banner. Take a final backup.
4. **Export:** each user exports their own rows (the format is `whispr.legacy-supabase.v1`, which `normalizeLegacyRows` reads) and imports them into the new client with their old password. An operator never decrypts or handles user archives.
5. **Switch:** point `app.example.com` at the new client.
   * **Rollback:** during the window, re-point DNS or the Vercel domain to the old deployment. The legacy project is unchanged, so rollback loses only messages sent on the new system.
6. **Verify there is no Supabase traffic:**
   * The new client bundle contains no `supabase.co` origin: `grep -r supabase.co client/.next/static` returns nothing.
   * The browser's network panel and CSP `connect-src` list only the Whispr API origin.

## 5. Decommissioning (requires a separate, explicit approval)

Do these only after the export window closes and the owner approves in writing, for example on #41:

1. Take a final encrypted backup of the Supabase database and record where it is kept and for how long.
2. Disable the Supabase Google provider; delete or rotate its Google OAuth client.
3. Rotate, then delete, Supabase API keys; remove the legacy env vars from Vercel and the GitHub secrets.
4. Pause the Supabase project, then delete it after the agreed retention period.
5. Record the date and the approver of each step on #41, then close it.
