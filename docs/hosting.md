# Hosting

SPPS is a static app. Cloudflare serves the `public` folder at `app.winmindperform.com`. Accounts, encrypted records
and reminders live on Supabase; the host never holds records. (Render hosted the app until 11 December 2026.)

## How it is set up

- **Cloudflare Worker `spps-block1`**, connected to this GitHub repository (branch `main`). Every merge to `main`
  deploys: build command empty, deploy command `npx wrangler deploy`.
- **`wrangler.jsonc`**: serves `public/` as static files with no Worker script. Preview addresses are off;
  `workers_dev` keeps `spps-block1.<subdomain>.workers.dev` available as a second address.
- **`public/_headers`**: security and caching headers (Content-Security-Policy, frame blocking, HSTS and so on).
  `tests/e2e.py` checks they are present and within Cloudflare's limits (100 rules, 2,000 characters each).
- **Clean addresses**: Cloudflare redirects `index.html` to `/` and `legal/terms.html` to `legal/terms`. The service
  worker stores clean copies so the installed app opens offline; the test server copies this behaviour.
- **No environment variables.** Public settings are in `public/config.js`. Secrets (push keys, Supabase server key)
  are Supabase edge function secrets.

## DNS

`winmindperform.com` is registered with Squarespace; its nameservers point to Cloudflare, so all DNS is managed in
Cloudflare. `app` is created by the Worker's custom domain. Every other record is **DNS only** (grey cloud):

| Name | Type | Points to | Used for |
|---|---|---|---|
| `@`, `www` | A, CNAME | Vercel | main website |
| `@` | MX, TXT (SPF), `mx._domainkey`, `_dmarc` | Mailgun | Squarespace email forwarding |
| `send`, `resend._domainkey` | MX, TXT | Amazon SES | Resend (sign-in emails from Supabase) |
| `mail` | CNAME | `send.forge.rmta.net` | email sending service |
| `@` | TXT | Google | site verification (2 records) |

Keep the website records DNS only: proxying them stops Vercel verifying the domain and renewing its certificate.
DMARC is strict (`p=reject`), so a broken DKIM record means rejected email.

## Checks after a hosting or DNS change

1. `https://app.winmindperform.com` opens; sign in works.
2. `https://app.winmindperform.com/.well-known/assetlinks.json` returns JSON for `com.winmindperform.spps`
   (the Android app link).
3. A password-reset email arrives (Resend), mail to the forwarded address arrives, and `winmindperform.com` loads.
4. securityheaders.com shows the headers from `public/_headers`.
