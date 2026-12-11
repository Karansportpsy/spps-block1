# SPPS Block 1 – Sport Psychology Practitioner Suite

A private practice record for sport psychologists: athlete records, session notes and next steps, competitions and pre-competition plans, questionnaire results, progress tracking and consent-gated coach summaries. Practitioners sign in with email on any device; records are **end-to-end encrypted**.

## How data is handled

- **Sign-in:** email + password through Supabase Auth (project `spps-block1`, region Mumbai `ap-south-1`). Email addresses are confirmed by link; password resets are by link.
- **Records passcode (separate from the sign-in password):** every record is encrypted in the browser with AES-256-GCM using a key derived from this passcode (PBKDF2-SHA-256, 600,000 rounds) **before** it is cached on the device or uploaded. The passcode never leaves the device. Supabase stores only the encrypted envelope; nobody with server access can read records. A forgotten passcode cannot be recovered.
- **Sync:** one encrypted vault per account with an optimistic version check. If two devices change records before syncing, the app asks which version to keep instead of overwriting. Offline changes stay encrypted on the device and upload on reconnect. The server keeps the 20 previous versions for undo.
- **Security policy:** `connect-src` allows only the app itself and the Supabase project URL. Only the publishable key ships in `public/config.js`; row-level security limits every row to its owner.
- No questionnaire items are stored: only the names and scores the practitioner enters.

## Project layout

```
public/                 everything that is deployed
  index.html            the app's page and styles
  app.js                the app's script (kept out of the page so the Content-Security-Policy can forbid inline scripts)
  theme-init.js         sets the saved theme before first paint
  config.js             Supabase URL + publishable key (public by design)
  vendor/               supabase-js 2.119.2, self-hosted (MIT, licence alongside)
  sw.js                 service worker: offline use and update prompt
  manifest.webmanifest  install settings
  _headers              Cloudflare: security + caching headers
  icons/  fonts/  logo.webp  favicon.svg
wrangler.jsonc          Cloudflare: serve public/ as static files
render.yaml             Render Blueprint (fallback host): same headers as public/_headers
tests/                  automated checks (not deployed)
  e2e.py                end-to-end tests: sign-up, two devices, offline, conflict, history
  mock_server.py        local server that behaves like Cloudflare Pages + in-memory Supabase stand-in
  mock-supabase.js      test-only replacement for supabase-js
  serve.py              plain local server applying render.yaml headers
  demo-fixture.js       fictional records for tests only
```

## Database (Supabase)

- `public.vaults` – one row per user: `envelope` (ciphertext JSON), `version`, `updated_at`, `updated_by_device`. RLS: owner only.
- `public.vault_history` – last 20 envelopes per user, written by trigger. RLS: owner may read and delete.
- `save_vault(p_envelope, p_expected_version, p_device)` – insert/update with version check; raises `version_conflict`.
- `delete_my_account()` – deletes the caller's auth user (cascades to their data).

## Test

```bash
pip install playwright pyyaml && playwright install chromium
python3 tests/e2e.py
```

## Deploy

1. Push to a branch, open a pull request, review, merge to `main`. Cloudflare redeploys `app.winmindperform.com` automatically (wrangler.jsonc; setup: docs/cloudflare-pages.md).
2. Supabase Auth settings (dashboard): Site URL `https://app.winmindperform.com`; Redirect URLs `https://app.winmindperform.com/**`; Confirm email on; custom SMTP via Resend.

## Releasing an update

1. Change `APP_VERSION` in `public/app.js`, `VERSION` in `public/sw.js`, and the `?v=` on the `app.js` script tag in `public/index.html` and in the `SHELL` list in `public/sw.js`, all to the same new number (the tests check they match).
2. Run the tests, commit, open a pull request, review, merge to `main`.
3. Open copies of the app show "A new version of SPPS is ready" with a **Reload** button. Records are not touched by updates.

## Licences

Application code and the SPPS logo: © Karanbir Singh, all rights reserved. Poppins font: SIL Open Font License 1.1 (`public/fonts/OFL.txt`). supabase-js: MIT (`public/vendor/supabase-LICENSE.txt`).
