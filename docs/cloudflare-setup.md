# Putting Cloudflare in front of SPPS (optional)

SPPS is a static app on Render with its records encrypted on the device, so Cloudflare is optional at launch. Render already
gives HTTPS and a CDN. Cloudflare adds a firewall, bot filtering and DNS management. Use the free plan first.

**Rule for every setting below: Cloudflare must not change, add or cache anything the app relies on.** The app uses a strict
Content-Security-Policy (`script-src 'self'`) and a service worker, so anything that injects code or rewrites files breaks it.

## Before you start
1. Write down every DNS record the domain has now (app, www, any email records such as MX, SPF, DKIM, DMARC). Cloudflare's
   import finds most of them. Check it against your list.
2. Keep access to the registrar. You will change the domain's nameservers there.
3. Pick a quiet time. DNS changes can take a few hours to settle.

## Settings
| Area | Setting | Why |
|---|---|---|
| DNS | `app` record on Render's target, proxied (orange cloud) | Brings traffic through Cloudflare. |
| DNS | Email records (MX, SPF, DKIM, DMARC) **DNS only** (grey cloud) | Mail must not be proxied. |
| SSL/TLS | Mode **Full (strict)** | Render has a valid certificate. "Flexible" causes redirect loops and weakens security. |
| SSL/TLS | Always Use HTTPS on. HSTS stays with Render | Render already sends HSTS. Avoid two different policies. |
| Speed → Optimization | **Rocket Loader off**, **Auto Minify off** | They rewrite scripts and break the CSP and the `?v=` file versioning. |
| Scrape Shield | **Email Address Obfuscation off** | It injects a script into pages. |
| Analytics | **Web Analytics off** | It injects a tracking beacon. SPPS holds confidential records and sends no analytics. |
| Caching | **Respect Existing Headers**. No "Cache Everything" rule | Render sets `no-cache` for `index.html`, `sw.js`, `manifest.webmanifest` and `/legal/*`. Caching them would stop updates reaching users. |
| Security | WAF managed rules and Bot Fight Mode on (defaults) | The main reason to add Cloudflare. |
| Rules | Do not add Transform Rules that change response headers | Render's security headers must arrive unchanged. |

## Check it worked
Open the app in a private window, then run these. Every header should match `render.yaml`:
```
curl -sI https://app.winmindperform.com/ | grep -i -E "content-security-policy|strict-transport|x-frame|referrer-policy|cache-control"
curl -sI https://app.winmindperform.com/sw.js | grep -i cache-control        # expect: no-cache
curl -sI https://app.winmindperform.com/.well-known/assetlinks.json         # expect: application/json
```
Then in the app: sign in, unlock, add a session, go offline and reload (it must open), and confirm there are no console errors.
Also confirm the Android app link file (`assetlinks.json`) still loads, since the Play Store app depends on it.

## If something breaks
Set the `app` record to **DNS only** (grey cloud). Traffic goes straight to Render again within minutes. Changing the
nameservers back at the registrar undoes everything.

## Not needed yet
Paid Cloudflare plans, Workers, and Cloudflare Access. Revisit when an institution asks for them or traffic justifies it.
