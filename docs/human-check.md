# Human check at sign-up and sign-in (Cloudflare Turnstile)

The check is built into the app but **off until a site key is set** in `public/config.js` (`turnstileSiteKey`). It is
free. Cloudflare's small box shows above the button (it says it is verifying, then success) and asks for a tick only when it is unsure. It runs on the sign-up, sign-in and
password-reset screens only, and on "Send the link again". People who are already signed in are never asked, because
refreshing a session does not need it.

## Switching it on (about ten minutes, in this order)
1. **Cloudflare**: Turnstile, Add widget. Name `SPPS`. Hostname `app.winmindperform.com`. Widget mode **Managed**.
   Save, then copy the **Site key** (public) and the **Secret key** (private; never put it in the repo or in chat).
2. **App**: put the Site key in `public/config.js` as `turnstileSiteKey`, merge, and wait for the Cloudflare deploy.
   Until the next step, the check runs but nothing enforces it, so nobody is affected.
3. **Supabase** (project spps-block1): Authentication, Attack Protection, turn on **Enable CAPTCHA
   protection**, choose **Turnstile**, paste the Secret key, save.
4. Test: open the app in a private tab, sign in, then try Create account and Forgot password.

## Switching it off (if sign-in ever fails for everyone)
Supabase, Authentication, Attack Protection, turn **Enable CAPTCHA protection** off. Sign-in works again
at once; the app then ignores the token. Nothing needs redeploying.

## What people may notice
- A short "Checking…" on the button if the check is still finishing.
- If the check cannot load (offline, or an ad blocker), a calm message and a **Try again** link. Nothing is sent.
- After creating an account, the waiting screen asks the person to tap **Continue** once they have opened the email link
  (a silent background sign-in cannot pass a human check). Opening the link in the same browser usually continues by itself too.

## Notes
- Each token works once and lasts five minutes; the app asks for a fresh one for every attempt.
- The page's Content-Security-Policy allows only `https://challenges.cloudflare.com` for scripts and frames (`public/_headers`).
- Cloudflare tells you not to host its script yourself, so the offline copy of the app does not include it.
- Privacy: Turnstile reads some browser signals to tell people from bots. Mention it in the Privacy Policy before switching on.
- Cloudflare publishes dummy keys for testing; the automated tests use a stand-in script instead and never contact Cloudflare.

The check needs the site address to confirm the hostname, so `public/_headers` uses `Referrer-Policy: strict-origin` (address only, never a path). Do not set it back to `no-referrer`.
