# Moving SPPS hosting from Render to Cloudflare

SPPS is a static app: Cloudflare serves the `public` folder exactly as it is (`wrangler.jsonc`). Accounts, records and reminders stay on
Supabase and do not move. The address stays `app.winmindperform.com`, so the Android app, Supabase sign-in links and
existing installs keep working.

What the repository already has for this:

- `public/_headers`: the same security and caching headers Render applied from `render.yaml`, in Cloudflare's format.
  The test suite checks the two files agree, so `render.yaml` remains a working fallback.
- `public/sw.js`: Cloudflare redirects (307 for Workers, 308 for Pages) `index.html` to `/` and `legal/terms.html` to `legal/terms`. The offline cache now
  stores clean copies, so the installed app still opens offline.
- `tests/mock_server.py` behaves like Cloudflare (same headers file, same redirects), so the full test run covers it.
- The Privacy Policy names Cloudflare as the host (version 2026-12-11.1). Users accept it once on their next sign-in.

## Steps

The site is already offline while Render is suspended, so there is no downtime to plan around.

1. **Merge the pull request** into `main`.

2. **Create the project.** Cloudflare dashboard (free account) → Compute & AI → Workers & Pages → Create application →
   import the GitHub repository. Give Cloudflare access to `spps-block1` only. Cloudflare now sets this up as a Worker
   that serves static files; `wrangler.jsonc` in the repository tells it to publish `public/` with no script.
   - Project name: **spps-block1** (must match `name` in `wrangler.jsonc`)
   - Build command: leave **empty**
   - Deploy command: **npx wrangler deploy**
   - Enable Preview builds: **off** (otherwise every branch gets a public address)
   - Protect with Cloudflare Access: off

   Deploy. You get an address like `https://spps-block1.<your-subdomain>.workers.dev`.

   **Pages or Workers?** Prefer Pages if the dashboard offers it (Create application → "Looking to deploy Pages? Get
   started" → Import an existing Git repository; framework preset None, build command empty, build output directory
   `public`, preview deployments off). A Pages site can take `app.winmindperform.com` with one CNAME record at your
   current DNS provider. A Worker can only use the domain once all of `winmindperform.com`'s DNS (its nameservers)
   moves to Cloudflare; Cloudflare copies the existing records, but check the email (MX) and Resend records afterwards.

3. **Check the workers.dev (or pages.dev) address** before touching the domain.
   - The landing page opens, and Terms, Privacy and Clinical disclaimer open from its footer.
   - `<your address>/.well-known/assetlinks.json` shows the JSON text (the Android link file).
   - Sign in with your own account and open an athlete. Email links (confirmation, reset) still point at
     `app.winmindperform.com`, so test those after step 5.
   - Send me the address and I will check the headers too.

4. **Add the domain in Cloudflare first.** In the project, Settings → Domains & Routes → Add → Custom domain (Pages: Custom domains → Set up a
   custom domain) → `app.winmindperform.com`. Cloudflare shows the record to create. Do this before step 5: if the DNS record
   is changed first, visitors see a 522 error until the domain is added.

5. **Point the domain at Cloudflare.** Workers: once the nameservers are on Cloudflare, delete the copied `app` record that points
   at Render (a Worker cannot take a name that already has a CNAME), then step 4 creates the record for you. Pages: where `winmindperform.com`'s DNS is managed today (the place you added Render's
   record), change the `app` record to:

   | Type  | Name  | Content                      |
   |-------|-------|------------------------------|
   | CNAME | `app` | the address Cloudflare shows |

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
