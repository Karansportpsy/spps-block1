# Moving SPPS hosting from Render to Cloudflare Pages

SPPS is a static app: Cloudflare Pages serves the `public` folder exactly as it is. Accounts, records and reminders stay on
Supabase and do not move. The address stays `app.winmindperform.com`, so the Android app, Supabase sign-in links and
existing installs keep working.

What the repository already has for this:

- `public/_headers`: the same security and caching headers Render applied from `render.yaml`, in Cloudflare's format.
  The test suite checks the two files agree, so `render.yaml` remains a working fallback.
- `public/sw.js`: Cloudflare redirects `index.html` to `/` and `legal/terms.html` to `legal/terms`. The offline cache now
  stores clean copies, so the installed app still opens offline.
- `tests/mock_server.py` behaves like Cloudflare Pages (same headers file, same redirects), so the full test run covers it.
- The Privacy Policy names Cloudflare as the host (version 2026-12-11.1). Users accept it once on their next sign-in.

## Steps

The site is already offline while Render is suspended, so there is no downtime to plan around.

1. **Merge the pull request** into `main`.

2. **Create the Pages project.** In the Cloudflare dashboard (free account): Workers & Pages → Create → Pages →
   Connect to Git. Authorise GitHub, pick `Karansportpsy/spps-block1`, branch `main`.
   - Framework preset: **None**
   - Build command: leave **empty**
   - Build output directory: **`public`**

   Deploy. You get an address like `https://spps-block1.pages.dev`. The dashboard layout changes from time to time; the
   three settings above are what matter.

3. **Check the pages.dev address** before touching the domain.
   - The landing page opens, and Terms, Privacy and Clinical disclaimer open from its footer.
   - `https://<your-project>.pages.dev/.well-known/assetlinks.json` shows the JSON text (the Android link file).
   - Sign in with your own account and open an athlete. Email links (confirmation, reset) still point at
     `app.winmindperform.com`, so test those after step 5.
   - Send me the pages.dev address and I will check the headers too.

4. **Add the domain in Cloudflare first.** Pages project → Custom domains → Set up a custom domain →
   `app.winmindperform.com` → Continue. Cloudflare shows the record to create. Do this before step 5: if the DNS record
   is changed first, visitors see a 522 error until the domain is added.

5. **Point the domain at Cloudflare.** Where `winmindperform.com`'s DNS is managed today (the place you added Render's
   record), change the `app` record to:

   | Type  | Name  | Content                      |
   |-------|-------|------------------------------|
   | CNAME | `app` | `<your-project>.pages.dev`   |

   Remove the old Render value rather than adding a second record. If the domain has CAA records, they must allow
   Cloudflare's certificate authorities, or the certificate will not issue. Wait until the custom domain shows **Active**
   (minutes to a few hours).

6. **Check the live site.**
   - `https://app.winmindperform.com` opens and is secure.
   - `https://app.winmindperform.com/.well-known/assetlinks.json` shows the JSON text.
   - Sign in, accept the updated Privacy Policy, open records, and send yourself a closed-app reminder test.
   - Open the installed app once while online so it picks up version 1.24.2.

7. **Close Render.** Once step 6 passes: in Render, remove the custom domain from the `spps-block1` service, delete the
   service, and downgrade the workspace to Hobby or close it so no further charges build up. Settle any invoice Render
   says is outstanding.

## Going back

`render.yaml` still describes the same site. Resume or recreate the Render service, add `app.winmindperform.com` there,
and point the `app` record back at Render.
