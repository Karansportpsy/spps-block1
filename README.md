# SPPS Block 1 – Sport Psychology Practitioner Suite

A private, **device-only** practice record for sport psychologists: athlete records, session notes and next steps, competitions and pre-competition plans, questionnaire results, progress tracking and consent-gated coach summaries.

## How data is handled

- Every record is stored **only in the browser on the practitioner's device**. The server hosts the app's files and nothing else; the app makes no network requests with data (enforced by the `connect-src 'self'` security policy).
- With a passcode set, all records are encrypted with AES-256-GCM using a key derived from the passcode (PBKDF2-SHA-256, 600,000 rounds). The key is held in memory only while unlocked.
- Backups are files the practitioner downloads; with a passcode they are encrypted too. If the passcode is lost, records cannot be recovered by anyone.
- No questionnaire items are stored: only the names and scores the practitioner enters.

## Project layout

```
public/                 everything that is deployed
  index.html            the app (HTML, CSS and JavaScript in one file)
  sw.js                 service worker: offline use and update prompt
  manifest.webmanifest  install settings
  icons/  fonts/  logo.webp  favicon.svg
render.yaml             Render Blueprint: static site + security headers
tests/                  automated checks (not deployed)
  e2e.py                end-to-end tests under production headers
  serve.py              local server applying render.yaml headers
  demo-fixture.js       fictional records for tests only
```

## Run locally

```bash
python3 tests/serve.py 8765     # then open http://127.0.0.1:8765
```

## Test

```bash
pip install playwright pyyaml && playwright install chromium
python3 tests/e2e.py
```

## Deploy on Render

1. In Render: **New → Blueprint**, choose this repository. Render reads `render.yaml` and creates the static site `spps-block1` with its security headers. No build step and no environment variables are needed.
2. Custom domain: in the site's **Settings → Custom Domains**, add the subdomain (`app.winmindperform.com`, already listed in `render.yaml`). At your DNS provider add a `CNAME` record from that subdomain to the site's `onrender.com` address. Render issues the HTTPS certificate automatically.
3. Every push to `main` redeploys automatically.

## Releasing an update

1. Change `APP_VERSION` in `public/index.html` **and** `VERSION` in `public/sw.js` to the same new number (the tests check they match).
2. Run the tests, commit, open a pull request, review, merge to `main`.
3. Open copies of the app show "A new version of SPPS is ready" with a **Reload** button. Records are not touched by updates.

## Licences

Application code and the SPPS logo: © Karanbir Singh, all rights reserved. Poppins font: SIL Open Font License 1.1 (`public/fonts/OFL.txt`).
