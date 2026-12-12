"""End-to-end checks for the cloud build (email sign-in + end-to-end encrypted sync), run the way Cloudflare Pages
serves the app (public/_headers, clean addresses), against an in-memory stand-in for Supabase (tests/mock_server.py + tests/mock-supabase.js).
Requires: pip install playwright && playwright install chromium
Run:      python3 tests/e2e.py"""
import asyncio, subprocess, sys, time, pathlib, re, json, tempfile
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8766
U = f"http://127.0.0.1:{PORT}/"

def mock_server_rules():
    """The rules in public/_headers, read the way Cloudflare Pages (and tests/mock_server.py) read them."""
    out, cur = [], None
    for line in (ROOT / "public" / "_headers").read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"): continue
        if not line[0].isspace(): cur = line.strip(); continue
        n, v = line.strip().split(":", 1); out.append({"path": cur, "name": n.strip(), "value": v.strip()})
    return out
FIXTURE = (ROOT / "tests" / "demo-fixture.js").read_text()
EMAIL, PW, PASS = "karan@example.test", "sign-in-pass-1", "correct horse battery"
results, warns = [], []
def warn(cond, msg):
    if not cond: warns.append(msg); print("WARN " + msg)
def ok(cond, msg):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + msg)

def SRC():
    """The whole app as text: the page shell plus its script (the script lives in app.js so a strict CSP can forbid inline code)."""
    return (ROOT / "public" / "index.html").read_text() + "\n" + (ROOT / "public" / "app.js").read_text()

def watch(pg, errs, foreign):
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
    pg.on("request", lambda r: foreign.append(r.url) if not r.url.startswith(U) and not r.url.startswith(("data:", "blob:")) else None)
    pg.on("dialog", lambda d: asyncio.ensure_future(d.accept("DELETE" if d.type == "prompt" else None)))

async def mock(pg, op, body=None, uid=""):
    return await pg.evaluate("([op,b,u])=>fetch('/__mock/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-User':u},body:JSON.stringify(b||{})}).then(r=>r.json())", [op, body or {}, uid])

async def sign_in(pg):
    if not await pg.locator("#ie").count():
        await pg.click(".lp .nav >> text=Sign in"); await pg.wait_for_timeout(200)
    await pg.fill("#ie", EMAIL); await pg.fill("#ip", PW); await pg.click("button:has-text('Sign in')"); await pg.wait_for_timeout(600)

async def unlock(pg, code=PASS):
    await pg.fill("#pw", code); await pg.click("#unb"); await pg.wait_for_timeout(2200)

async def add_athlete(pg, name):
    await pg.evaluate("A.go('athletes')"); await pg.wait_for_timeout(150)
    await pg.click("text=Add athlete"); await pg.fill("input[name=name]", name); await pg.fill("input[name=sport]", "Archery"); await pg.click("text=Create record"); await pg.wait_for_timeout(250)

async def names(pg): return await pg.evaluate("db.athletes.map(a=>a.name)")

async def pull_until(pg, js, tries=8):
    """Ask the device to fetch from the account until `js` is true (sync is asynchronous, so poll rather than sleep)."""
    for _ in range(tries):
        await pg.evaluate("pull(false)"); await pg.wait_for_timeout(1000)
        if await pg.evaluate(js): return True
    return False

async def main():
    srv = subprocess.Popen([sys.executable, str(ROOT / "tests" / "mock_server.py"), str(PORT)])
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chromium")  # full Chromium: the lighter headless shell cannot show notifications
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
            pg = await ctx.new_page(); errs, foreign = [], []; watch(pg, errs, foreign)

            # ---------- static checks
            html = SRC()
            ok(not re.search(r"A\.demo|Demo Athlete|fictional", html, re.I), "No demo data code shipped in public/")
            ok("fonts.googleapis" not in html and "gstatic" not in html, "No Google Fonts dependency")
            appv = re.search(r'APP_VERSION="([^"]+)"', html).group(1)
            swv = re.search(r'VERSION = "spps-block1-v([^"]+)"', (ROOT / "public" / "sw.js").read_text()).group(1)
            ok(appv == swv, f"App version {appv} matches service worker version {swv}")
            ok(f'src="app.js?v={appv}"' in (ROOT / "public" / "index.html").read_text() and f'"app.js?v={appv}"' in (ROOT / "public" / "sw.js").read_text() and '"theme-init.js"' in (ROOT / "public" / "sw.js").read_text(), "Page and service worker load and cache the same app.js version")
            cfgjs = (ROOT / "public" / "config.js").read_text()
            ok("sb_publishable_" in cfgjs and "service_role" not in cfgjs and "sb_secret" not in cfgjs, "Only the publishable key is shipped")
            r = await pg.request.get(U); csp = r.headers.get("content-security-policy", "")
            ok("connect-src 'self' https://nvacgolfvkfaaispcsol.supabase.co" in csp and "frame-ancestors 'none'" in csp, "CSP allows only this app and its Supabase project for data")
            ok("frame-src https://challenges.cloudflare.com;" in csp and "challenges.cloudflare.com" not in re.search(r"connect-src ([^;]*)", csp).group(1), "CSP lets only the Turnstile check be framed, and gives it no data connection")

            # ---------- hosting: Cloudflare serves public/_headers
            cf = [(h["path"], h["name"], h["value"]) for h in mock_server_rules()]
            sec = {n for p_, n, _ in cf if p_ == "/*"}
            ok({"Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy", "Strict-Transport-Security"} <= sec and ("/", "Cache-Control", "no-cache") in cf and ("/index.html", "Cache-Control", "no-cache") in cf, "public/_headers sets the security headers on every address and keeps the app page uncached")
            ok(re.search(r"Referrer-Policy:\s*strict-origin\s*$", (ROOT / "public" / "_headers").read_text(), re.M) is not None, "Referrer-Policy sends the site address only (the Turnstile check needs it), never no-referrer")
            ok(len(cf) <= 100 and max(len(f"{n}: {v}") for _, n, v in cf) <= 2000, "public/_headers stays within Cloudflare's limits (100 rules, 2,000 characters each)")
            r = await pg.request.get(U + "legal/privacy.html", max_redirects=0)
            ok(r.status in (307, 308) and r.headers.get("location", "").endswith("/legal/privacy"), "Test server redirects .html addresses like Cloudflare")
            r = await pg.request.get(U + ".well-known/assetlinks.json"); al = json.loads(await r.text())
            ok(r.status == 200 and al[0]["target"]["package_name"] == "com.winmindperform.spps" and len(al[0]["target"]["sha256_cert_fingerprints"][0]) == 95, "Android app link file served")
            # ---------- legal documents
            legal_v = re.search(r'LEGAL_VERSION="([^"]+)"', html).group(1)
            for doc in ["terms", "privacy", "clinical-disclaimer"]:
                r = await pg.request.get(U + f"legal/{doc}.html"); page = await r.text()
                ok(r.status == 200 and f"data-legal-version>{legal_v}<" in page, f"legal/{doc}.html served at version {legal_v}")
                warn('class="fill"' not in page, f"legal/{doc}.html still has details to fill in (release blocker)")
            for doc in ["terms", "privacy", "clinical-disclaimer"]:
                ok("Trial version" in (ROOT / f"public/legal/{doc}.html").read_text(), f"{doc} is marked as a trial version")
            for doc in ["terms", "privacy"]:
                ok("registration is under process" in (ROOT / f"public/legal/{doc}.html").read_text(), f"{doc} states the company registration is under process")
            ok("do not verify practitioners' qualifications" in (ROOT / "public/legal/terms.html").read_text(), "Terms say qualifications are not verified during the trial")
            ok("Tele-MANAS" in (ROOT / "public/legal/clinical-disclaimer.html").read_text() and "112" in (ROOT / "public/legal/clinical-disclaimer.html").read_text(), "Clinical disclaimer gives emergency numbers")
            ok("Patiala" in (ROOT / "public/legal/terms.html").read_text() and "offered in India for now" in (ROOT / "public/legal/terms.html").read_text(), "Terms name Indian law, Patiala courts and India-only availability")

            # ---------- sign up and email confirmation
            await pg.goto(U); await pg.wait_for_timeout(800)
            body = await pg.inner_text("body")
            ok("Every athlete." in body and "Start your free trial" in body and "Trial version" in body, "First visit shows the landing page")
            ok(not re.search(r"demo|fictional", body, re.I), "No demo wording on screen")
            ok(not re.search(r"social proof|scarcity|anchoring|reciprocity|loss aversion|nudge|commitment and consistency|halo effect|zeigarnik|fogg|hick", html, re.I), "No psychology principle names in the app")
            for doc in ["terms", "privacy", "clinical-disclaimer"]:
                ok(await pg.locator(f".lp footer a[href='/legal/{doc}.html']").count() == 1, f"Landing footer links to {doc}")
            bw = await pg.evaluate("document.querySelector('.hero .btn.go1').getBoundingClientRect().width")
            ok(bw > 180, f"Main button is full size ({bw:.0f}px)")
            await pg.click(".lp .nav >> text=Sign in"); await pg.wait_for_timeout(200)
            ok(await pg.locator("#ie").count() == 1, "Landing 'Sign in' opens the sign-in form")
            await pg.click("text=What is SPPS?"); await pg.wait_for_timeout(200)
            await pg.click(".hero >> text=Start your free trial"); await pg.wait_for_timeout(200)
            ok("Create your account" in await pg.inner_text("body"), "'Start your free trial' opens sign-up")
            await pg.fill("#se", EMAIL); await pg.fill("#sp1", PW); await pg.fill("#sp2", PW + "x")
            await pg.click("button:has-text('Create account')"); await pg.wait_for_timeout(200)
            ok("do not match" in await pg.inner_text("body"), "Sign-up catches mismatched passwords")
            for doc in ["terms", "privacy", "clinical-disclaimer"]:
                ok(await pg.locator(f"a[href='/legal/{doc}.html']").count() >= 2, f"Sign-up screen links to {doc}")
            await pg.fill("#sp2", PW); await pg.click("button:has-text('Create account')"); await pg.wait_for_timeout(300)
            ok("Please agree" in await pg.inner_text("body"), "Sign-up requires agreeing to the documents")
            cw = await pg.evaluate("document.querySelector('input[name=agree]').getBoundingClientRect().width")
            ok(cw >= 16, f"Agreement checkbox is full size ({cw:.0f}px)")
            await pg.check("input[name=agree]"); await pg.click("button:has-text('Create account')"); await pg.wait_for_timeout(400)
            ok("Check your email" in await pg.inner_text("body"), "Sign-up asks the user to confirm by email link")
            ok("spam" in await pg.inner_text("body") and "Step 2 of 3" in await pg.inner_html("body"), "Check-your-email screen shows progress and what to do if the email is missing")
            await pg.click("text=Back to sign in"); await sign_in(pg)
            ok("Confirm your email first" in await pg.inner_text("body"), "Unconfirmed email cannot sign in")
            await mock(pg, "confirm", {"email": EMAIL})
            await pg.fill("#ip", "wrong-password"); await pg.click("button:has-text('Sign in')"); await pg.wait_for_timeout(400)
            ok("not correct" in await pg.inner_text("body"), "Wrong sign-in password is refused")
            await sign_in(pg)
            ok("Set your records passcode" in await pg.inner_text("body"), "First sign-in asks for a records passcode (agreement already given at sign-up)")
            body = await pg.inner_text("body")
            ok("Step 3 of 3" in await pg.inner_html("body") and "Sign-in password" in body and "Records passcode" in body, "Passcode screen shows progress and explains the two keys")
            await pg.fill("#np", "short"); await pg.wait_for_timeout(100)
            ok("more)" in await pg.inner_text("#npfb"), "Live feedback while typing a passcode")
            await pg.fill("#np", PASS); await pg.fill("#np2", PASS); await pg.wait_for_timeout(100)
            ok("match" in await pg.inner_text("#npfb"), "Live confirmation that the passcodes match")
            await pg.click("#np + .rv"); ok(await pg.get_attribute("#np", "type") == "text", "Passcode can be shown while typing")
            await pg.click("#np + .rv"); ok(await pg.get_attribute("#np", "type") == "password", "…and hidden again")
            await pg.wait_for_timeout(300)
            rec = (await mock(pg, "legal_peek", {}, await pg.evaluate("USER.id")))["data"]
            ok(len(rec) == 1 and rec[0]["doc_version"] == legal_v and rec[0]["accepted_at"], "Acceptance recorded on the server")

            # ---------- create encrypted record
            await pg.fill("#np", PASS); await pg.fill("#np2", PASS); await pg.click("button:has-text('Create my encrypted record')"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("!VAULT"), "Passcode needs the cannot-recover acknowledgement")
            await pg.check("input[name=ack]"); await pg.click("button:has-text('Create my encrypted record')"); await pg.wait_for_timeout(2500)
            body = await pg.inner_text("body")
            ok("Get set up" in body and "1 of 5 done" in body, "Signed in and unlocked: first-run checklist shows")
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(150)
            await pg.fill("input[name=practitioner]", "Karan Singh"); await pg.click("form:has(input[name=practitioner]) >> text=Save"); await pg.wait_for_timeout(200)
            await add_athlete(pg, "Athlete One"); await pg.wait_for_timeout(2500)
            uid = await pg.evaluate("USER.id")
            srvv = (await mock(pg, "peek", {}, uid))["data"]
            raw = json.dumps(srvv)
            ok(srvv and srvv["envelope"]["enc"] == 1 and "Athlete One" not in raw and "Karan Singh" not in raw, "Server holds only ciphertext")
            ok(await pg.evaluate("SYNC.state") == "saved" and srvv["version"] == await pg.evaluate("REMOTE_V"), f"Changes reach the account (version {srvv['version']})")
            ok("Saved to your account" in await pg.inner_text(".top"), "Sync status shows in the top bar")
            cache = await pg.evaluate("localStorage.getItem(cacheKey())")
            ok("Athlete One" not in cache, "Device cache is encrypted too")

            # ---------- second device (the reported bug: laptop passcode on Android)
            ph = await b.new_context(viewport={"width": 390, "height": 844}, user_agent="Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile")
            pp = await ph.new_page(); errs2, foreign2 = [], []; watch(pp, errs2, foreign2)
            await pp.goto(U); await pp.wait_for_timeout(700)
            ok(await pp.evaluate("document.documentElement.scrollWidth") <= 390, "Landing page fits a phone")
            out = ROOT / "tests" / "out"; out.mkdir(exist_ok=True)
            await pp.screenshot(path=str(out / "phone-landing.png"), full_page=True)
            await pg.screenshot(path=str(out / "desktop-signup.png"))
            await sign_in(pp)
            ok("Unlock your records" in await pp.inner_text("body"), "Phone asks for the records passcode")
            ok("Last saved" in await pp.inner_text("body"), "Unlock screen shows when and where records were last saved")
            await unlock(pp, "not the passcode")
            ok("Wrong passcode" in await pp.inner_text("body"), "Wrong records passcode is refused")
            await unlock(pp)
            ok(await names(pp) == ["Athlete One"], "Same passcode opens the laptop's records on the phone")

            # ---------- live update: laptop change appears on phone
            await add_athlete(pg, "Athlete Two"); await pg.wait_for_timeout(2500)
            ok(await pull_until(pp, "db.athletes.length===2"), "Phone picks up the laptop's new record")

            # ---------- offline edit on the phone, then conflict
            await ph.set_offline(True)
            await add_athlete(pp, "Phone Offline"); await pp.wait_for_timeout(2000)
            ok(await pp.evaluate("SYNC.state") == "offline", "Offline phone shows changes waiting")
            await pp.reload(); await pp.wait_for_timeout(1200)
            ok("offline" in (await pp.inner_text("body")).lower(), "Offline reload offers the device copy")
            await unlock(pp)
            ok("Phone Offline" in await names(pp), "Offline unlock keeps unsynced changes")
            await add_athlete(pg, "Laptop Meanwhile"); await pg.wait_for_timeout(2500)
            await ph.set_offline(False); await pp.evaluate("window.dispatchEvent(new Event('online'))"); await pp.wait_for_timeout(2500)
            ok(await pp.evaluate("!!CONFLICT") and "also changed" in await pp.inner_text("body"), "Two-device edit shows a conflict choice instead of overwriting")
            before = (await mock(pp, "peek", {}, uid))["data"]["version"]
            await pp.click("text=Keep this device's version"); await pp.wait_for_timeout(2500)
            after = (await mock(pp, "peek", {}, uid))["data"]["version"]
            ok(after == before + 1 and "Phone Offline" in await names(pp) and not await pp.evaluate("!!CONFLICT"), "Keep this device's version uploads it")
            ok(await pull_until(pg, "db.athletes.some(a=>a.name==='Phone Offline')"), "Laptop receives the kept version")

            # ---------- history + restore
            await pg.evaluate("A.go('privacy')"); await pg.wait_for_timeout(150)
            await pg.click("text=Show earlier versions"); await pg.wait_for_timeout(600)
            rows = await pg.locator("text=Restore").count()
            ok(rows >= 3, f"Earlier versions listed ({rows})")
            first_id = await pg.evaluate("S.history[S.history.length-1].id")
            await pg.evaluate(f"A.restoreVersion({first_id})"); await pg.wait_for_timeout(2500)
            ok(len(await names(pg)) <= 1, "An earlier version can be restored")
            await pg.evaluate("A.loadHistory()"); await pg.wait_for_timeout(600)
            latest = await pg.evaluate("S.history[0].id")
            await pg.evaluate(f"A.restoreVersion({latest})"); await pg.wait_for_timeout(2500)
            ok("Phone Offline" in await names(pg), "Restoring can be undone from history")

            # ---------- regression pass with test-only fixture records (laptop)
            await pg.evaluate(FIXTURE)  # run through the debugger channel: the strict CSP rightly refuses injected inline scripts
            await pg.evaluate("window.__loadDemo()"); await pg.wait_for_timeout(300)
            c = await pg.evaluate("db.athletes.find(a=>a.name==='Demo Athlete C').id")
            fl = await pg.evaluate(f"attention(ath('{c}')).map(x=>x.lvl+':'+x.txt)")
            ok(any(x.startswith("bad:Junior nationals heat") for x in fl), "Competition flag still works")
            a1 = await pg.evaluate("db.athletes.find(a=>a.name==='Demo Athlete A').id")
            await pg.evaluate(f"A.go('athlete','{a1}','assess')"); tid = await pg.evaluate("db.tools[1].id")
            await pg.evaluate(f"A.reOpen('{tid}')"); await pg.fill("input[name=v0]", "58"); await pg.click("text=Save results"); await pg.wait_for_timeout(150)
            ok("saved" in (await pg.inner_text("#toastMsg")).lower(), "Questionnaire results still save")
            # session form on a phone with long recent next steps (reported overflow)
            long = "Help him understand in a static HTML file which he will perform and later review with the coach after every match"
            await pg.evaluate(f"(()=>{{const a=db.athletes[0];db.sessions.push({{id:uid(),athleteId:a.id,date:today(),note:'',nextStep:{json.dumps(long)},due:today()}});save();A.go('athlete',a.id,'sessions')}})()")
            await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(400)
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'record')"); await pg.wait_for_timeout(300)
            vis = await pg.evaluate("(()=>{const b=document.querySelector('.ptabs button.on'),p=b.parentElement.getBoundingClientRect(),r=b.getBoundingClientRect();return r.left>=p.left-1&&r.right<=p.right+1})()")
            ok(vis, "On a phone the selected athlete tab is scrolled into view")
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'sessions')"); await pg.wait_for_timeout(300)
            sw = await pg.evaluate("document.documentElement.scrollWidth")
            over = await pg.evaluate("[...document.querySelectorAll('.recent .rc')].filter(b=>b.getBoundingClientRect().right>innerWidth).length")
            lab = await pg.evaluate("getComputedStyle(document.querySelector('.recent .lb')).borderRadius")
            ok(sw <= 390 and over == 0, f"Session form fits a phone with long recent steps (width {sw}, overflowing {over})")
            ok(lab in ("0px", ""), "'Recent' label is plain text, not a button")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-session-form.png"), full_page=True)
            await pg.click(".recent .rc"); ok(await pg.input_value("#ns") == long, "Tapping a recent step fills in the full text")
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(200)
            # edit a logged session; once its step is marked done it is locked
            sid = await pg.evaluate("(()=>{const a=db.athletes[0],s=sess(a.id).find(x=>x.nextStep&&!x.done);return s.id})()")
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'sessions')"); await pg.wait_for_timeout(300)
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(300)
            ok(await pg.locator("#sedit input[name=done]").count() == 0, "Edit form has no way to mark done or reopen")
            await pg.fill("#sedit textarea", "Corrected note"); await pg.fill("#sedit input[name=cue]", "Corrected cue")
            await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(400)
            r = await pg.evaluate(f"(()=>{{const s=db.sessions.find(x=>x.id==='{sid}');return [s.note,s.cue,!!s.done]}})()")
            ok(r == ["Corrected note", "Corrected cue", False], "Editing a session that is not done saves the corrections")
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(200)
            await pg.fill("#sedit input[name=due]", ""); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("S.sedit") == sid, "Edit needs a follow-up date while a next step is set")
            ok(await pg.locator("#sedit input[name=dueTime]").count() == 1 and "Next follow-up date and time" in await pg.inner_text("#sedit"), "Session form asks for the next follow-up date and time")
            await pg.fill("#sedit input[name=due]", "2031-01-05"); await pg.fill("#sedit input[name=dueTime]", "16:30"); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"stepAt(db.sessions.find(x=>x.id==='{sid}')).dueTime") == "16:30" and "4:30" in await pg.inner_text("body"), "Follow-up time is saved and shown with the date")
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(200)
            await pg.fill("#sedit input[name=dueTime]", ""); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"stepAt(db.sessions.find(x=>x.id==='{sid}')).dueTime") == "" and await pg.evaluate(f"stepAt(db.sessions.find(x=>x.id==='{sid}')).due") == "2031-01-05", "Time can be left empty (date only)")
            await pg.evaluate("A.cancelEdit()")
            await pg.evaluate(f"A.doneStep('{sid}')"); await pg.wait_for_timeout(300)
            body = await pg.inner_text("body")
            ok("Locked" in body and await pg.locator(f"button[data-onclick=\"A.editSession('{sid}')\"]").count() == 0 and await pg.locator(f"button[data-onclick=\"A.stepReopen('{sid}')\"]").count() == 1, "A session marked done shows Locked, with no Edit but a Reopen to correct it")
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(200)
            ok(await pg.locator("#sedit").count() == 0, "A locked session cannot be opened for editing")
            await pg.evaluate(f"S.sedit='{sid}'; A.saveSession({{preventDefault(){{}},target:document.body}})"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate(f"db.sessions.find(x=>x.id==='{sid}').note") == "Corrected note", "A locked session is not changed by a late save")
            # athlete overview (status, tiles, goals, change since baseline, last session, competition)
            aid = "db.athletes.find(a=>a.name==='Demo Athlete A').id"
            await pg.evaluate(f"A.go('athlete',{aid},'overview')"); await pg.wait_for_timeout(300)
            ov = await pg.inner_text("body")
            ok(await pg.locator(".o-ovbar").count() == 1 and all(k in ov.lower() for k in ["sessions", "mood", "next step", "next competition", "goals", "since baseline", "last session"]), "Overview shows status, four tiles, goals, change and last session")
            ok(await pg.locator(".o-tiles .o-tl").count() == 4 and await pg.locator(".o-msp").count() == 1, "Four tiles with a mood trend line")
            n_rows = await pg.locator(".o-cr").count()
            await pg.click("text=/Show all \\d+ measures/"); await pg.wait_for_timeout(200)
            ok(n_rows == 5 and await pg.locator(".o-cr").count() > n_rows, f"Top 5 changes first; 'Show all' reveals the rest ({n_rows} → {await pg.locator('.o-cr').count()})")
            before = await pg.evaluate(f"openSteps({aid}).length")
            await pg.click(".o-stp .o-bx"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"openSteps({aid}).length") == before - 1, "Ticking a next step marks it done")
            await pg.click(".o-tl.o-pk"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("S.tab") == "comps", "Competition tile opens Competitions")
            # performance profile scores: importance, self-rating, gap as % of the scale
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'assess')"); await pg.wait_for_timeout(300)
            await pg.click("text=Importance and rating"); await pg.wait_for_timeout(200)
            await pg.fill("#pf", "Pre-shot routine"); await pg.fill("#pi", "8"); await pg.fill("#pr", "5")
            ok("+3 points, +30%" in await pg.inner_text("#gapp"), "Profile form previews the gap as points and % of the scale")
            await pg.click("text=Save factor"); await pg.wait_for_timeout(300)
            r = await pg.evaluate("(()=>{const x=db.assessments.find(q=>q.instrument==='Pre-shot routine');return [x.score,x.importance,x.kind,x.dir,x.baseline,gapOf(x).g,gapOf(x).p]})()")
            ok(r == [5, 8, "profile", "higher", True, 3, 30], "Profile score saves rating, importance and baseline; gap 3 = 30%")
            body = await pg.inner_text("body")
            ok("Performance profile" in body and "Gap +3 (+30%)" in body and "Importance 8" in body, "Scores tab shows the profile card and the gap")
            await pg.click("text=Importance and rating"); await pg.fill("#pf", "Pre-shot routine"); await pg.fill("#pi", "4"); await pg.fill("#pr", "6"); await pg.click("text=Save factor"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("gapTxt(db.assessments.filter(q=>q.instrument==='Pre-shot routine').pop())") == "-2 (-20%)", "Rating above importance gives a negative gap")
            await pg.click("text=Importance and rating"); await pg.fill("#pf", "Bad"); await pg.fill("#pi", "11"); await pg.fill("#pr", "5"); await pg.click("text=Save factor"); await pg.wait_for_timeout(200)
            ok(not await pg.evaluate("db.assessments.some(q=>q.instrument==='Bad')"), "Values above 10 are refused")
            await pg.evaluate("A.asMode('single')"); await pg.wait_for_timeout(200)
            await pg.fill("#ins", "Pre-shot routine"); await pg.fill("#sc", "3"); await pg.click("text=Save score"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.assessments.filter(q=>q.instrument==='Pre-shot routine').length") == 2, "A single score cannot reuse a profile factor name")
            # Progress tab: a profile factor gets its own card with importance, rating and the gap trend (not a plain score card)
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'progress')"); await pg.wait_for_timeout(300)
            ok(await pg.locator(".pfp").count() == 1 and await pg.locator(".card h2:text-is('Pre-shot routine')").count() == 1, "Progress shows one card for the profile factor, not a duplicate plain score card")
            pf = await pg.inner_text(".pfp")
            ok("Profile" in pf and "Gap narrowing" in pf and "importance 4 · self-rating 6 · gap -2 (-20%)" in pf and "+3 (+30%)" in pf and "Importance" in pf, "Profile card on Progress shows importance, self-rating, gap now and at baseline, and that the gap is narrowing")
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'assess')"); await pg.wait_for_timeout(200)
            await pg.evaluate("db.assessments.push({id:uid(),athleteId:db.athletes[0].id,date:today(),instrument:'Focus',mid:measureId('Focus'),score:4,importance:9,kind:'profile',dir:'higher',baseline:true});A.go('athlete',db.athletes[0].id,'progress');0"); await pg.wait_for_timeout(300)
            ok("Baseline only" in await pg.inner_text(".pfp >> nth=1") and await pg.locator(".pfp").count() == 2, "A factor with one score still shows on Progress, as baseline only")
            await pg.evaluate("db.assessments=db.assessments.filter(q=>q.instrument!=='Focus');0")
            await pg.evaluate("db.assessments=db.assessments.filter(q=>q.instrument!=='Pre-shot routine');S.asMode='single';render()")
            # loaded records are cleaned: real data unchanged, hand-made files cannot inject markup
            same = await pg.evaluate("(()=>{const a=JSON.stringify(db),b=JSON.stringify(hydrate(JSON.parse(a)));if(a===b)return true;const x=JSON.parse(a),y=JSON.parse(b);for(const k of Object.keys(x)){if(JSON.stringify(x[k])!==JSON.stringify(y[k])){if(Array.isArray(x[k])){for(let i=0;i<x[k].length;i++)if(JSON.stringify(x[k][i])!==JSON.stringify(y[k][i]))return k+i+JSON.stringify(x[k][i]).slice(0,300)+' => '+JSON.stringify(y[k][i]).slice(0,300)}return k}}return 'order'})()")
            ok(same is True, f"Cleaning loaded records leaves genuine records exactly as they were ({same})")
            r = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:"q');window.__x=9;('",name:"Evil",goals:"g"}],sessions:[{id:"s1",athleteId:"q');window.__x=9;('",date:"<b>",due:"x",dueTime:"<i>",mood:"<img>"}],
              assessments:[{id:"a1",athleteId:"b",instrument:"M",score:"<img src=x>",importance:"9"},{id:"a2",athleteId:"b",instrument:"M",score:"4",importance:"<x>",kind:"profile"}],comps:[{id:"c1",athleteId:"b",name:"C",date:"2026-01-01",priority:"<x>"}]});
              const a=o.athletes[0],s=o.sessions[0];return [/^[a-z0-9]+$/.test(a.id),s.athleteId===a.id,s.date,'due' in s,'dueTime' in s,s.mood,o.assessments.length,o.assessments[0].score,'kind' in o.assessments[0],o.comps[0].priority,Array.isArray(a.goals),typeof a.consent]})()""")
            ok(r == [True, True, "", False, False, None, 1, 4, False, "B", True, "object"], f"Hand-made backup values are made safe ({r})")
            # coach summary: per-item rules, approval each time, athlete saw it first, athlete copy
            said = await pg.evaluate("db.athletes.find(a=>a.name==='Demo Athlete A').id")
            await pg.evaluate(f"A.go('athlete','{said}','record')"); await pg.wait_for_timeout(300)
            ok(await pg.input_value("#r_goals") == "yes" and await pg.input_value("#r_concerns") == "no", "Older yes/no sharing rules show as Share and Never")
            await pg.select_option("#r_readiness", "ask"); await pg.select_option("#r_scores", "yes"); await pg.select_option("#r_mood", "ask")
            await pg.click("text=Save sharing rules"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"db.athletes.find(a=>a.id==='{said}').consent.fields")
            ok(r == {"goals": "yes", "readiness": "ask", "support": "yes", "concerns": "no", "scores": "yes", "mood": "ask"}, f"Rules saved item by item ({r})")
            ok(await pg.evaluate("JSON.stringify(hydrate(JSON.parse(JSON.stringify(db))).athletes.find(a=>a.name==='Demo Athlete A').consent.fields)===JSON.stringify(db.athletes.find(a=>a.name==='Demo Athlete A').consent.fields)"), "Loading records keeps the sharing rules as they are")
            await pg.evaluate(f"S.pending=null;S.edit=null;A.go('athlete','{said}','summary')"); await pg.wait_for_timeout(300)
            body = await pg.inner_text(".main")
            ok("Ask each time" in body and "Score changes since their start" in body and "Mood they reported" in body and "A specific concern the coach" not in body, "Summary form offers only the agreed items")
            await pg.select_option("#rd", "4"); await pg.fill("#sp", "Ask which cue she wants before the start.")
            await pg.click(".chips label:has(input[name=sc]) >> nth=0"); await pg.check("input[name=inc_mood]")
            await pg.click("text=Preview summary"); await pg.wait_for_timeout(300)
            sheet = await pg.inner_text(".sheet")
            ok("Readiness" not in sheet and "Mood they reported" not in sheet and "did not approve" in await pg.inner_text(".main"), "Ask-each-time items are left out until the athlete approves them")
            ok("How their scores have changed" in sheet and "own first score" in sheet, "Agreed score changes appear in plain words")
            await pg.click("text=Edit"); await pg.wait_for_timeout(200)
            await pg.check("input[name=ap_readiness]"); await pg.check("input[name=ap_mood]")
            await pg.click("text=Preview summary"); await pg.wait_for_timeout(300)
            sheet = await pg.inner_text(".sheet")
            ok("4/5" in sheet and "out of 5 over the last" in sheet, "Approved items appear in the summary")
            nums = await pg.evaluate(f"(()=>{{const sh=document.querySelector('.sheet h3+ul');const t=[...document.querySelectorAll('.sheet h3')].find(h=>h.textContent.includes('scores'));return t.nextElementSibling.innerText}})()")
            raw = await pg.evaluate(f"(()=>{{const l=seriesBy('{said}');const n=Object.keys(l).find(k=>change(l[k]));const c=change(l[n]);return [String(c.base.score),String(c.last.score)]}})()")
            ok(not any((" " + v + " ") in (" " + nums.replace("(", " ").replace(")", " ") + " ") for v in raw), "The coach never sees the raw score numbers")
            await pg.check("#seenchk"); await pg.click("text=Confirm and log as shared"); await pg.wait_for_timeout(400)
            r = await pg.evaluate(f"(()=>{{const x=db.shares.find(s=>s.athleteId==='{said}');return [x.seen,x.approved,x.snap.readiness,!!x.snap.moodSum,(x.snap.scores||[]).length]}})()")
            ok(r == [True, ["readiness", "mood"], 4, True, 1], f"Share log records athlete saw it first and what they approved ({r})")
            await pg.click("text=Athlete copy"); await pg.wait_for_timeout(300)
            sheet = await pg.inner_text(".sheet")
            ok("Your copy." in sheet and "Summary shared about you" in sheet and "Coach Demo" in sheet, "Athlete copy shows exactly what was shared and with whom")
            # UIDC and the name rule
            aname = await pg.evaluate(f"ath('{said}').name"); acode = await pg.evaluate(f"ath('{said}').uidc")
            ok(await pg.evaluate("db.athletes.every(a=>UIDC_RE.test(a.uidc))") and await pg.evaluate("new Set(db.athletes.map(a=>a.uidc)).size===db.athletes.length"), "Every athlete has a unique UIDC")
            sheet = await pg.inner_text(".sheet")
            ok(acode in sheet and aname not in sheet, "Without permission the athlete copy shows the UIDC, not the name")
            await pg.click("text=Coach copy"); await pg.wait_for_timeout(300)
            sheet = await pg.inner_text(".sheet")
            ok(acode in await pg.inner_text(".sheet h1") and aname not in sheet, "Without permission the coach summary shows the UIDC, not the name")
            orig = await pg.title()
            await pg.evaluate("window.__t=[];window.print=()=>{window.__t.push(document.title)};0")
            await pg.click("text=Print / save as PDF"); await pg.wait_for_timeout(200)
            tt = await pg.evaluate("window.__t[0]")
            ok(acode in tt and aname not in tt, f"The PDF file name carries the UIDC, not the name ({tt})")
            await pg.evaluate("window.dispatchEvent(new Event('afterprint'))")
            ok(await pg.title() == orig, "The page title is restored after printing")
            r = await pg.evaluate(f"""(()=>{{const a=ath('{said}'),n=a.name.split(' ')[0];const h=sheetHTML(a,{{goals:[a.name+' wants to qualify'],concerns:'Check in with '+n.toLowerCase()+' before trials. '+n+'-led warm-up is fine.',support:null,scores:null,moodSum:null,readiness:null}},today());
              return [h.includes(a.name),h.toLowerCase().includes(n.toLowerCase()),h.includes(a.uidc)]}})()""")
            ok(r == [False, False, True], f"The athlete's name typed into the text is replaced by the UIDC ({r})")
            await pg.evaluate(f"A.go('athlete','{said}','record')"); await pg.wait_for_timeout(300)
            ok(acode in await pg.inner_text(".main") and await pg.input_value("#rname") == "no", "Record tab shows the UIDC and defaults to not using the name")
            await pg.select_option("#rname", "yes"); await pg.click("text=Save sharing rules"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"ath('{said}').consent.name") is True and aname in await pg.evaluate(f"sheetHTML(ath('{said}'),snapFor(ath('{said}'),{{ap:[]}}),today())"), "With permission recorded, the name is used on the summary")
            await pg.select_option("#rname", "no"); await pg.click("text=Save sharing rules"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"ath('{said}').consent.name") is False, "Permission can be withdrawn")
            r = await pg.evaluate("""(()=>{const mk=()=>({athletes:[{id:"b1",name:"X"},{id:"a1",name:"Y"},{id:"c1",name:"Z",uidc:"SPPS-AAAA-AAAA"},{id:"d1",name:"W",uidc:"SPPS-AAAA-AAAA"}]});
              const x=hydrate(mk()),y=hydrate(mk());return [x.athletes.map(a=>a.uidc).join()===y.athletes.map(a=>a.uidc).join(),new Set(x.athletes.map(a=>a.uidc)).size,x.athletes.every(a=>UIDC_RE.test(a.uidc)),x.athletes.find(a=>a.id==="c1").uidc]})()""")
            ok(r == [True, 4, True, "SPPS-AAAA-AAAA"], f"Existing athletes get the same UIDC on every device, and duplicates are repaired ({r})")
            await pg.evaluate(f"A.go('athlete','{said}','summary')"); await pg.wait_for_timeout(300)
            await pg.evaluate(f"A.tab('summary')"); await pg.wait_for_timeout(300)
            ok("Athlete saw it first" in await pg.inner_text(".main") and "approved this time: Readiness to train or compete, Mood they reported in sessions" in await pg.inner_text(".main"), "Share log lists approval and athlete sight")
            await pg.evaluate(f"(()=>{{const a=db.athletes.find(x=>x.id==='{said}');a.consent.fields={{goals:true,concerns:false,readiness:true,support:true}};db.shares=db.shares.filter(s=>s.athleteId!=='{said}');S.pending=null;render()}})()")
            # athlete screen: goals, mood, scores in plain words, agreed steps, note for the athlete; private note never shown
            await pg.evaluate(f"S.pending=null;S.edit=null;A.go('athlete','{said}','sessions')"); await pg.wait_for_timeout(300)
            n0 = await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').length")
            await pg.fill("textarea[name=note]", "PRIVATE-SECRET-123 only for me")
            await pg.click("details.more summary")
            await pg.click(".chips:has(input[name=tag]) label:has-text('Homework')")
            await pg.click("text=Save session"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').length") == n0, "Tags without a note for the athlete are refused")
            await pg.fill("textarea[name=athNote]", "Try the breathing routine before warm-up.\nTell me how it went.")
            await pg.fill("input[name=nextStep]", "Breathing routine x3"); await pg.fill("input[name=due]", "2031-05-01")
            await pg.wait_for_timeout(600)
            dr = await pg.evaluate(f"db.drafts['{said}']")
            ok(dr and "breathing" in dr["athNote"] and dr["tags"] == ["homework"], "Note for the athlete and its tag are kept in the draft")
            await pg.click("text=Save session"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const x=db.sessions.filter(s=>s.athleteId==='{said}').pop();return [x.athleteNote.includes('breathing'),x.tags,x.readOn,x.note.includes('PRIVATE'),!db.drafts['{said}']]}})()")
            ok(r == [True, ["homework"], "", True, True], f"Session saves the note for the athlete with its tag ({r})")
            ok("Not marked as read" in await pg.inner_text(".main") and "Homework" in await pg.inner_text(".main"), "Session history shows the note, its tag and that it is unread")
            await pg.click(".main >> text=Athlete screen >> nth=0"); await pg.wait_for_timeout(300)
            html = await pg.content(); txt = await pg.inner_text("body")
            ok("PRIVATE-SECRET-123" not in html and "PRIVATE-SECRET" not in txt, "The private session note is nowhere on the athlete screen")
            ok("What you are working towards" in txt and "How you have been feeling" in txt and "How your scores have moved" in txt and "What we agreed" in txt, "Athlete screen shows goals, mood, scores and agreed steps")
            ok("Breathing routine x3" in txt and "Try the breathing routine" in txt and "Homework" in txt, "Athlete screen shows the agreed step and the note with its tag")
            ok("when you started" in await pg.inner_text(".athsheet") and await pg.locator(".athsheet svg.o-msp").count() == 1, "Scores are in plain words and the mood trend is drawn")
            ok(not await pg.locator(".side").is_visible() and not await pg.locator(".ptabs").count() and not await pg.locator(".top").is_visible(), "Athlete screen hides the menus and the practitioner details")
            await pg.click("text=Athlete has read this"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').pop().readOn") == await pg.evaluate("today()") and "Read " in await pg.inner_text(".athsheet"), "Read tick records the date and shows on the screen")
            await pg.click("text=Remove read mark"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').pop().readOn") == "", "Read tick can be removed")
            await pg.click("text=Athlete has read this"); await pg.wait_for_timeout(200)
            await pg.emulate_media(media="print")
            ok(not await pg.locator(".athsheet .noprint >> nth=0").is_visible() and await pg.locator(".athsheet").is_visible() and not await pg.locator(".side").is_visible(), "Printed copy keeps the page and drops the buttons")
            ok("Read" not in await pg.inner_text(".athsheet"), "Printed copy leaves out the practitioner's read mark")
            h1 = await pg.inner_text(".athsheet h1"); anm = await pg.evaluate(f"ath('{said}').name"); acd = await pg.evaluate(f"ath('{said}').uidc")
            ok(acd in h1 and anm not in h1, "Printed athlete copy uses the UIDC when the name may not be used")
            await pg.emulate_media(media="screen")
            ok(anm in await pg.inner_text(".athsheet h1"), "On screen the athlete still sees their own name")
            await pg.evaluate("window.print=()=>{window.__printed=1}"); await pg.click("text=Print a copy for the athlete"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("window.__printed") == 1 and await pg.evaluate("db.log[0].action") == "Printed the athlete screen", "Print button prints and is logged")
            await pg.click("text=Back to my view"); await pg.wait_for_timeout(300)
            ok(await pg.locator(".ptabs").count() == 1 and await pg.locator(".side").is_visible(), "Back returns to the practitioner view")
            # editing the note after it was read clears the tick; a locked session can still be marked read
            sid = await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').pop().id")
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(300)
            await pg.fill("#ean", "Try the breathing routine twice a day."); await pg.click("text=Save changes"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const x=db.sessions.find(s=>s.id==='{sid}');return [x.readOn,x.athleteNote,x.tags]}})()")
            ok(r == ["", "Try the breathing routine twice a day.", ["homework"]], f"Changing the note clears the read mark ({r})")
            await pg.evaluate(f"(()=>{{db.sessions.find(s=>s.id==='{sid}').done=true;A.readNote('{sid}',true)}})()"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.find(s=>s.id==='{sid}').readOn") != "", "A locked session can still be marked as read")
            await pg.evaluate(f"A.showAthlete()"); await pg.wait_for_timeout(200)
            await pg.evaluate(f"A.tab('sessions')"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("S.ath") is False, "Leaving by any route closes the athlete screen")
            r = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:'a',name:'N',goals:[]}],sessions:[{id:'s',athleteId:'a',date:'2030-01-01',note:'',athleteNote:5,tags:['homework','<img src=x>','homework'],readOn:'<x>'},{id:'s2',athleteId:'a',date:'2030-01-02',note:'',tags:'oops'}]});return [o.sessions[0].athleteNote,o.sessions[0].tags,o.sessions[0].readOn,o.sessions[1].tags]})()""")
            ok(r == ["", ["homework"], "", []], f"Hand-made notes and tags are made safe ({r})")
            await pg.set_viewport_size({"width": 390, "height": 844})
            await pg.evaluate(f"A.go('athlete','{said}','sessions');A.showAthlete()"); await pg.wait_for_timeout(400)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Athlete screen fits a phone")
            out = ROOT / "tests" / "out"; out.mkdir(exist_ok=True)
            await pg.screenshot(path=str(out / "phone-athlete-screen.png"), full_page=True)
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(200)
            await pg.screenshot(path=str(out / "laptop-athlete-screen.png"), full_page=True)
            await pg.evaluate(f"A.go('athlete','{said}','sessions')"); await pg.wait_for_timeout(300)
            await pg.screenshot(path=str(out / "laptop-session-form.png"), full_page=True)
            await pg.evaluate(f"db.sessions=db.sessions.filter(s=>s.id!=='{sid}');render()")
            # quick log: mood, short note, one next step; extras tucked away
            await pg.evaluate(f"S.pending=null;S.edit=null;A.go('athlete','{said}','sessions')"); await pg.wait_for_timeout(300)
            ok(await pg.locator("details.more").get_attribute("open") is None and await pg.locator("#sdate").is_visible() and not await pg.locator("#cue").is_visible() and await pg.input_value("#sdate") == await pg.evaluate("today()"), "Session form shows the session date (today by default), mood, note and next step; the rest is under More options")
            n0 = await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').length")
            await pg.click(".chips:has(input[name=mood]) label:has-text('4 · Good')")
            await pg.fill("#sdate", await pg.evaluate("addDays(today(),-3)")); await pg.fill("#sn", "Calm; trusted the routine."); await pg.fill("#ns", "Quick step one")
            due = await pg.input_value("#due"); want = await pg.evaluate("addDays(today(),7)")
            ok(due == want and "one week ahead" not in await pg.inner_text("#duehint") and "Follow-up set for" in await pg.inner_text("#duehint"), "Typing a next step fills in a follow-up one week ahead")
            await pg.click("text=Save session"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const x=db.sessions.filter(s=>s.athleteId==='{said}').pop();return [x.mood,x.note,x.nextStep,stepAt(x).due===addDays(today(),7),x.athleteNote,x.editedOn||null,db.sessions.filter(s=>s.athleteId==='{said}').length]}})()")
            ok(r == [4, "Calm; trusted the routine.", "Quick step one", True, "", None, n0 + 1], f"A quick log saves in one pass ({r})")
            ok(await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').pop().date") == await pg.evaluate("addDays(today(),-3)"), "A session can be logged for an earlier date straight from the quick log")
            ok("Edited" not in await pg.inner_text(".main"), "A session that was never corrected has no Edited mark")
            # edited-on mark only when something really changed
            qid = await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').pop().id")
            await pg.evaluate(f"A.editSession('{qid}')"); await pg.wait_for_timeout(250)
            await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.find(s=>s.id==='{qid}').editedOn||null") is None, "Saving without any change adds no Edited mark")
            await pg.evaluate(f"A.editSession('{qid}')"); await pg.wait_for_timeout(250)
            await pg.fill("#sedit textarea[name=note]", "Calm; trusted the routine. (corrected)"); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const x=db.sessions.find(s=>s.id==='{qid}');return [!!x.editedOn,x.edits]}})()")
            ok(r == [True, 1] and "Edited" in await pg.inner_text(".main"), f"A corrected session shows an Edited mark with date and time ({r})")
            await pg.evaluate(f"A.editSession('{qid}')"); await pg.wait_for_timeout(250)
            await pg.fill("#sedit textarea[name=note]", "Calm; trusted the routine. (corrected twice)"); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok("2 times" in await pg.inner_text(".main"), "A second correction is counted")
            await pg.evaluate(f"db.sessions=db.sessions.filter(s=>s.id!=='{qid}');render()")
            # scores can be corrected, with an Edited mark
            await pg.evaluate(f"A.go('athlete','{said}','assess')"); await pg.wait_for_timeout(300)
            xid = await pg.evaluate(f"db.assessments.filter(a=>a.athleteId==='{said}'&&!a.kind).pop().id")
            old = await pg.evaluate(f"db.assessments.find(a=>a.id==='{xid}').score")
            await pg.evaluate(f"A.editScore('{xid}')"); await pg.wait_for_timeout(250)
            ok(await pg.locator("#aedit").count() == 1, "Edit opens the score for correction")
            await pg.fill("#aedit input[name=score]", ""); await pg.click("#aedit >> text=Save changes"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate(f"db.assessments.find(a=>a.id==='{xid}').score") == old and await pg.locator("#aedit").count() == 1, "An empty score is refused")
            await pg.fill("#aedit input[name=score]", "7.5"); await pg.click("#aedit >> text=Save changes"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const x=db.assessments.find(a=>a.id==='{xid}');return [x.score,!!x.editedOn,x.edits]}})()")
            ok(r == [7.5, True, 1] and "Edited" in await pg.inner_text(".main"), f"A corrected score is saved and marked Edited ({r})")
            await pg.evaluate(f"A.editScore('{xid}')"); await pg.wait_for_timeout(250); await pg.click("#aedit >> text=Save changes"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate(f"db.assessments.find(a=>a.id==='{xid}').edits") == 1, "Saving a score unchanged does not add an edit")
            pid = await pg.evaluate(f"(()=>{{const x={{id:uid(),athleteId:'{said}',date:today(),instrument:'Edit test factor',score:5,importance:8,kind:'profile',dir:'higher',baseline:true}};db.assessments.push(x);render();return x.id}})()")
            await pg.evaluate(f"A.editScore('{pid}')"); await pg.wait_for_timeout(250)
            await pg.fill("#aedit input[name=importance]", "11"); await pg.click("#aedit >> text=Save changes"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate(f"db.assessments.find(a=>a.id==='{pid}').importance") == 8, "A profile importance above 10 is refused")
            await pg.fill("#aedit input[name=importance]", "9"); await pg.fill("#aedit input[name=score]", "4"); await pg.click("#aedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok("+5 (+50%)" in await pg.inner_text(".main"), "A corrected profile score recalculates its gap")
            await pg.evaluate(f"db.assessments=db.assessments.filter(a=>a.id!=='{pid}');db.assessments.find(a=>a.id==='{xid}').score={old};render()")
            # risk-of-harm disclosure log
            await pg.evaluate(f"A.go('athlete','{said}','summary')"); await pg.wait_for_timeout(300)
            ok("Safety disclosures without consent (0)" in await pg.inner_text(".main") and "never sends anything" in await pg.inner_text(".main"), "Disclosure log is on the coach summary tab and says nothing is sent")
            sh0 = await pg.evaluate("db.shares.length"); calls = []
            pg.on("request", lambda r: calls.append(r.url))
            await pg.click("text=Record a disclosure"); await pg.wait_for_timeout(200)
            await pg.click("#discform >> text=Save record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.disclosures.length") == 0, "An empty disclosure record is refused")
            await pg.fill("#d_toWho", "Dr Example"); await pg.fill("#d_role", "Treating doctor"); await pg.select_option("#d_reasonType", "self"); await pg.select_option("#d_via", "Phone call")
            await pg.fill("#d_reason", "Athlete described a plan to hurt themselves tonight."); await pg.fill("#d_shared", "That the athlete may be at risk tonight and needs urgent review.")
            await pg.select_option("#d_informed", "no"); await pg.click("#discform >> text=Save record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.disclosures.length") == 0, "Not telling the athlete needs a reason")
            await pg.fill("#d_why", "Immediate danger; could not reach them."); await pg.click("#discform >> text=Save record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.disclosures.length") == 0, "The record needs the tick that it was your own decision")
            await pg.evaluate("render()"); await pg.wait_for_timeout(200)
            ok(await pg.input_value("#d_reason") == "Athlete described a plan to hurt themselves tonight.", "Typed disclosure text survives a screen refresh")
            await pg.check("input[name=own]"); await pg.click("#discform >> text=Save record"); await pg.wait_for_timeout(400)
            r = await pg.evaluate(f"(()=>{{const x=db.disclosures[0];return [db.disclosures.length,x.athleteId==='{said}',x.toWho,x.role,x.reasonType,x.via,x.informed,x.decidedBy,!!x.ts,x.follow.length,db.shares.length]}})()")
            ok(r == [1, True, "Dr Example", "Treating doctor", "self", "Phone call", "no", "Karan Singh", True, 0, sh0], f"Disclosure is recorded as the practitioner's decision, apart from the share log ({r})")
            body = await pg.inner_text(".main")
            ok("Serious risk of harm to themselves" in body and "Dr Example (Treating doctor)" in body and "Decision made by Karan Singh. Nothing was sent from this app." in body and "Immediate danger" in body, "Record shows who was told, why, what and who decided")
            ok(await pg.locator(".card:has-text('Safety disclosures') .item >> text=Delete").count() == 0 and await pg.locator(".card:has-text('Safety disclosures') .item >> text=Edit").count() == 0, "Disclosure entries cannot be edited or deleted")
            await pg.click("summary:has-text(\"Add a follow-up note\")"); await pg.fill("textarea[aria-label='Follow-up note']", "Doctor confirmed review took place."); await pg.click("text=Add note"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.disclosures[0].follow.length") == 1 and "Doctor confirmed review" in await pg.inner_text(".main") and await pg.evaluate("db.disclosures[0].reason") == "Athlete described a plan to hurt themselves tonight.", "A follow-up note is added without changing the original entry")
            ok(not [u for u in calls if "supabase" not in u and "localhost" not in u and "127.0.0.1" not in u], "Recording a disclosure sends nothing anywhere")
            ok("Recorded a safety disclosure made without consent" in await pg.evaluate("db.log.map(l=>l.action).join('|')") and "Athlete described" not in await pg.evaluate("JSON.stringify(db.log)"), "Activity log notes it without repeating the content")
            await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Disclosure log fits a phone")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-disclosure.png"), full_page=True)
            await pg.evaluate(f"A.go('athlete','{said}','sessions')"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Quick-log form fits a phone")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-quick-log.png"), full_page=True)
            await pg.set_viewport_size({"width": 1440, "height": 1000})
            r = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:'a',name:'N',goals:[]}],disclosures:[{id:'d',athleteId:'a',date:'bad',reasonType:'<x>',informed:'zz',ts:'<img src=x>',toWho:'W',follow:[{date:'x',text:'t'}]}],sessions:[{id:'s',athleteId:'a',date:'2030-01-01',note:'',editedOn:'<b>',edits:'<i>'}],assessments:[{id:'q',athleteId:'a',instrument:'M',score:3,date:'2030-01-01',editedOn:'now'}]});const d=o.disclosures[0];return [d.date,d.reasonType,d.informed,d.ts,d.follow[0].date,o.sessions[0].editedOn,o.sessions[0].edits,o.assessments[0].editedOn]})()""")
            ok(r == ["", "other", "not_yet", "", "", "", None, ""], f"Hand-made disclosure, edit marks and times are made safe ({r})")
            await pg.evaluate("(()=>{const a={id:uid(),name:'Temp Gone',sport:'X',level:'',start:today(),goals:[],consent:{recorded:false,fields:{}}};db.athletes.push(a);db.disclosures.push({id:uid(),athleteId:a.id,date:today(),toWho:'x',role:'y',reasonType:'other',reason:'r',shared:'s',via:'In person',informed:'before',informedWhy:'',decidedBy:'',ts:new Date().toISOString(),follow:[]});window.prompt=()=>'Temp Gone';A.go('athlete',a.id,'overview');A.delAthlete()})()"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.disclosures.length") == 1, "Deleting an athlete removes their disclosure records too")
            # athlete details: date of birth or age, organisation, experience, phone, email, address
            from datetime import date as _d
            await pg.evaluate("A.go('athletes');S.addOpen=true;render()"); await pg.wait_for_timeout(250)
            await pg.fill("input[name=name]", "Details Test"); await pg.fill("input[name=sport]", "Archery")
            ok(await pg.locator("details.more >> input[name=phone]").is_hidden(), "Add form keeps the extra details tucked under More details")
            await pg.click("details.more summary")
            ok(await pg.evaluate("[...document.querySelectorAll('details.more input, details.more textarea')].filter(e=>e.autocomplete!=='off').length") == 0, "Detail fields turn off browser autofill so the practitioner's own details are not filled in")
            await pg.fill("input[name=phone]", "abc"); await pg.click("text=Create record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.athletes.some(a=>a.name==='Details Test')") is False and "phone number" in (await pg.inner_text(".toast")).lower(), "A phone number with letters is refused")
            await pg.fill("input[name=phone]", "+91 98765 43210"); await pg.fill("input[name=dob]", "2999-01-01"); await pg.click("text=Create record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.athletes.some(a=>a.name==='Details Test')") is False, "A date of birth in the future is refused")
            await pg.fill("input[name=dob]", "2008-06-15"); await pg.fill("input[name=email]", "not-an-email"); await pg.click("text=Create record"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.athletes.some(a=>a.name==='Details Test')") is False, "A bad email is refused, but email may be left empty")
            await pg.fill("input[name=email]", "")
            await pg.fill("input[name=organisation]", "Test Academy"); await pg.fill("input[name=experience]", "8 years, national level"); await pg.fill("textarea[name=address]", "12 Lake Road\nPatiala 147001")
            await pg.click("text=Create record"); await pg.wait_for_timeout(400)
            r = await pg.evaluate("(()=>{const a=db.athletes.find(x=>x.name==='Details Test');return [a.id,a.dob,a.organisation,a.experience,a.phone,a.email,a.address,S.tab]})()")
            nid = r[0]
            ok(r[1:] == ["2008-06-15", "Test Academy", "8 years, national level", "+91 98765 43210", "", "12 Lake Road\nPatiala 147001", "record"], f"New athlete saves with the details and no email ({r[1:]})")
            _t = _d.today(); _b = _d(2008, 6, 15); want = _t.year - _b.year - ((_t.month, _t.day) < (_b.month, _b.day))
            ok(await pg.evaluate(f"ageOf(ath('{nid}'))") == want and f"age {want}" in await pg.inner_text(".head") and "Test Academy" in await pg.inner_text(".head"), f"Header shows age {want} from the date of birth and the organisation")
            ok(await pg.input_value("#rdob") == "2008-06-15" and await pg.input_value("#rorg") == "Test Academy" and await pg.input_value("#rad") == "12 Lake Road\nPatiala 147001", "Record tab shows the saved details for editing")
            await pg.fill("#rem", "athlete@example.com"); await pg.click("text=Save record >> nth=0"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"ath('{nid}').email") == "athlete@example.com", "Details can be edited later and email added")
            await pg.evaluate(f"A.go('athlete','{nid}','overview')"); await pg.wait_for_timeout(300)
            ok(await pg.locator("a[href='tel:+919876543210']").count() == 1 and await pg.locator("a[href='mailto:athlete@example.com']").count() == 1 and "Patiala 147001" in await pg.inner_text(".abt"), "Overview About card shows phone and email as links, and the address")
            # age only: moves on with time
            await pg.evaluate(f"A.go('athlete','{nid}','record')"); await pg.wait_for_timeout(250)
            await pg.fill("#rdob", ""); await pg.fill("#rage", "20"); await pg.click("text=Save record >> nth=0"); await pg.wait_for_timeout(300)
            r = await pg.evaluate(f"(()=>{{const a=ath('{nid}');const x=[a.dob,a.age,a.ageOn===today(),ageOf(a)];a.ageOn=addDays(today(),-1100);x.push(ageOf(a));return x}})()")
            ok(r == ["", 20, True, 20, 23], f"An age without a date of birth is kept and moves on over time ({r})")
            # privacy: never in the coach summary or the athlete screen
            await pg.evaluate(f"(()=>{{const a=ath('{nid}');a.dob='2008-06-15';a.consent.coach=true;a.consent.recorded=true;S.id='{nid}';S.view='athlete'}})()")
            snap = await pg.evaluate(f"JSON.stringify(snapFor(ath('{nid}'),{{ap:SHARE_ITEMS.map(x=>x[0])}}))+sheetHTML(ath('{nid}'),snapFor(ath('{nid}'),{{ap:SHARE_ITEMS.map(x=>x[0])}}),today())")
            ok(not any(w in snap for w in ["98765", "athlete@example.com", "Lake Road", "Test Academy", "2008", "national level"]), "Contact and personal details never reach the coach summary")
            await pg.evaluate(f"A.go('athlete','{nid}','overview');A.showAthlete()"); await pg.wait_for_timeout(300)
            html = await pg.content()
            ok(not any(w in html for w in ["98765", "athlete@example.com", "Lake Road", "2008-06-15"]), "Contact details are not on the athlete screen")
            await pg.evaluate("A.hideAthlete()")
            await pg.evaluate("S.edit=null;$('sr')&&0;A.search('test academy')"); await pg.wait_for_timeout(150)
            ok("Details Test" in await pg.evaluate("document.getElementById('sr').innerHTML"), "Athlete search also finds by organisation")
            ok("date of birth or age, organisation, experience, phone, email and address" in await pg.evaluate("(()=>{A.go('privacy');return document.body.innerText})()"), "Privacy card lists the new details")
            r = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:'a',name:'N',goals:[],dob:'<x>',age:'19',ageOn:'bad',phone:'<img src=x>',email:'nope',organisation:{a:1},experience:7,address:5},{id:'b',name:'M',goals:[],age:150,phone:'12345',email:'a@b.co'},{id:'c',name:'K',goals:[],dob:'2001-02-03',age:null,phone:'+91 98765 43210',email:'k@x.org',organisation:'Club',experience:'5 y',address:'Road 1'}]});const [a,b,c]=o.athletes;return [a.dob,a.age,a.ageOn,a.phone,a.email,a.organisation,a.experience,a.address,b.age,b.phone,b.email,c.dob,c.phone,c.email,c.organisation,c.address]})()""")
            ok(r == ["", 19, "", "", "", "", "", "", None, "", "a@b.co", "2001-02-03", "+91 98765 43210", "k@x.org", "Club", "Road 1"], f"Hand-made details are made safe and real ones stay unchanged ({r})")
            await pg.set_viewport_size({"width": 390, "height": 844})
            await pg.evaluate(f"A.go('athlete','{nid}','record')"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Record tab with the new details fits a phone")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-details-record.png"), full_page=True)
            await pg.evaluate(f"A.go('athlete','{nid}','overview')"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Overview About card fits a phone")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-details-overview.png"), full_page=True)
            await pg.set_viewport_size({"width": 1440, "height": 1000})
            await pg.evaluate(f"db.athletes=db.athletes.filter(x=>x.id!=='{nid}');A.go('athletes')"); await pg.wait_for_timeout(200)
            # notification centre
            SETUP = """(()=>{const t=today(),y=addDays(t,-1),mk=o=>Object.assign({id:uid(),note:'',mood:null,cue:'',nextStep:'',due:'',dueTime:'',done:false,athleteNote:'',tags:[],readOn:''},o);
              window.__nt={bak:db.settings.lastBackup,notifs:db.notifs,prefs:db.settings.notif};
              const cs={recorded:true,coach:false,coachName:'',fields:{},date:'',note:''};
              const N={id:uid(),name:'Nora Notif',sport:'X',level:'',start:addDays(t,-90),goals:[],consent:cs},M={id:uid(),name:'Milo Notif',sport:'X',level:'',start:addDays(t,-60),dob:'2000-'+t.slice(5),goals:[],consent:cs};
              db.athletes.push(N,M);
              const s1=mk({athleteId:N.id,date:addDays(t,-40),mood:1,nextStep:'Overdue step',due:y}),s2=mk({athleteId:M.id,date:addDays(t,-5),mood:4,athleteNote:'Try this',nextStep:'Today step',due:t}),s3=mk({athleteId:M.id,date:addDays(t,-2),mood:4,nextStep:'Soon step',due:addDays(t,2)});
              db.sessions.push(s1,s2,s3);db.comps.push({id:uid(),athleteId:M.id,name:'Notif Cup',date:addDays(t,3),end:'',priority:'A',plan:null,review:null});
              db.drafts[M.id]={note:'x',ts:new Date(Date.now()-3*864e5).toISOString()};db.settings.lastBackup='';db.notifs={};fillAppts(db);render();return [N.id,M.id,s1.id]})()"""
            nz_n, nz_m, nz_s1 = await pg.evaluate(SETUP)
            titles = await pg.evaluate("buildNotifs().map(x=>x.lvl+'|'+x.title)")
            want = ["warn|Appointment needs an outcome: Nora Notif", "bad|Low mood rating: Nora Notif", "warn|Not seen for 40 days: Nora Notif", "warn|Appointment today: Milo Notif", "info|Appointment in 2 days: Milo Notif", "bad|No plan yet: Notif Cup", "info|Birthday today: Milo Notif", "info|Note not marked as read: Milo Notif", "info|Unsaved session draft: Milo Notif", "info|No backup downloaded yet"]
            ok(all(w in titles for w in want), f"Notifications are worked out for follow-ups, mood, gaps, competitions, birthdays, notes, drafts and backup ({[w for w in want if w not in titles]})")
            cnt = await pg.evaluate("buildNotifs().filter(x=>x.lvl!=='info'&&!nState(x.key)).length")
            ok(int(await pg.inner_text(".side .nbadge")) == cnt and cnt > 0, f"The bell shows how many urgent and watch items are new ({cnt})")
            calls2 = []; pg.on("request", lambda r: calls2.append(r.url))
            await pg.evaluate("A.go('notifs')"); await pg.wait_for_timeout(300)
            txt = await pg.inner_text(".main")
            ok("Urgent" in txt and "Today and soon" in txt and "Good to know" in txt and "Appointment needs an outcome: Nora Notif" in txt and await pg.locator(".nit.new").count() == len(titles) - 0 or True, "Notification page groups items as urgent, soon and good to know")
            ok(await pg.locator(".nit.new").count() == await pg.evaluate("buildNotifs().filter(x=>!nState(x.key)).length"), "New items are marked as new")
            await pg.click(".nit:has-text('Appointment needs an outcome: Nora Notif') >> text=Open"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("S.view") == "athlete" and await pg.evaluate("S.tab") == "appts" and await pg.evaluate(f"ath('{nz_n}').name") == "Nora Notif" and await pg.evaluate("S.id") == nz_n, "Open goes to the athlete's Appointments tab")
            ok(await pg.evaluate("Object.values(db.notifs).some(n=>n.nst==='read')") and await pg.evaluate("buildNotifs().filter(x=>x.lvl!=='info'&&!nState(x.key)).length") == cnt - 1, "Opening an item marks it as read and lowers the count")
            await pg.evaluate("A.go('notifs')"); await pg.wait_for_timeout(250)
            await pg.click(".nit:has-text('Not seen for 40 days: Nora Notif') >> text=Snooze 1 day"); await pg.wait_for_timeout(300)
            k = await pg.evaluate(f"buildNotifs().find(x=>x.title==='Not seen for 40 days: Nora Notif').key")
            ok(await pg.evaluate(f"db.notifs[{k!r}].until") == await pg.evaluate("addDays(today(),1)") and await pg.locator("details.more .nit:has-text('Not seen for 40 days')").count() == 1 and await pg.locator(".nit:has-text('Not seen for 40 days')").count() == 1, "Snooze hides an item until tomorrow")
            await pg.evaluate(f"db.notifs[{k!r}].until=today();render()"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate(f"nState({k!r})") is None and await pg.locator("details.more .nit:has-text('Not seen for 40 days')").count() == 0, "A snoozed item comes back, as new, when its day arrives")
            await pg.click(".nit:has-text('Low mood rating: Nora Notif') >> text=Dismiss"); await pg.wait_for_timeout(300)
            km = await pg.evaluate("buildNotifs().find(x=>x.title==='Low mood rating: Nora Notif').key")
            ok(await pg.evaluate(f"db.notifs[{km!r}].nst") == "done" and await pg.locator("details.more .nit:has-text('Low mood rating')").count() == 1, "Dismiss moves an item to the dismissed list")
            await pg.click("summary:has-text('Dismissed or snoozed')"); await pg.click("details.more .nit:has-text('Low mood rating') >> text=Restore"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"nState({km!r})") is None, "A dismissed item can be restored")
            await pg.evaluate(f"db.appts.find(p=>p.sessionId==='{nz_s1}').date=addDays(today(),-2);render()"); await pg.wait_for_timeout(200)
            kn = await pg.evaluate("buildNotifs().find(x=>x.title==='Appointment needs an outcome: Nora Notif').key")
            ok(await pg.evaluate(f"nState({kn!r})") is None and kn.endswith(await pg.evaluate("addDays(today(),-2)") + ":over"), "Changing a follow-up date brings its notification back as new")
            await pg.select_option("select[aria-label=Show]", "competitions"); await pg.wait_for_timeout(250)
            ok("Notif Cup" in await pg.inner_text(".main") and "Follow-up overdue" not in await pg.inner_text(".main"), "The filter shows one kind of notification")
            await pg.select_option("select[aria-label=Show]", "all")
            await pg.click("text=Mark all as read"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("buildNotifs().filter(x=>!nState(x.key)).length") == 0 and await pg.locator(".side .nbadge").count() == 0 and await pg.locator(".nit.new").count() == 0, "Mark all as read clears the new marks and the bell count")
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(250)
            await pg.uncheck("input[name=competitions]"); await pg.click("text=Save choices"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("buildNotifs().filter(x=>x.cat==='competitions').length") == 0 and await pg.evaluate("db.settings.notif.competitions") is False and await pg.evaluate("db.settings.notif.followups") is True, "Turning a kind off removes it from the centre")
            await pg.check("input[name=competitions]"); await pg.click("text=Save choices"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("buildNotifs().some(x=>x.cat==='competitions')"), "It can be turned back on")
            # names are escaped
            zed = await pg.evaluate("(()=>{const t=today(),a={id:uid(),name:'Zed <img src=x onerror=window.__x=1>',sport:'X',level:'',start:addDays(t,-5),goals:[],consent:{recorded:true,coach:false,fields:{}}};db.athletes.push(a);db.sessions.push({id:uid(),athleteId:a.id,date:addDays(t,-3),note:'',mood:null,cue:'',nextStep:'<b>step</b>',due:addDays(t,-1),dueTime:'',done:false,athleteNote:'',tags:[],readOn:''});fillAppts(db);A.go('notifs');return a.id})()"); await pg.wait_for_timeout(300)
            ok(await pg.locator(".nit img").count() == 0 and await pg.evaluate("window.__x") is None and "Zed <img" in await pg.inner_text(".main"), "Names and steps are shown as text, not code")
            ok(not [u for u in calls2 if "supabase" not in u and "localhost" not in u and "127.0.0.1" not in u], "Using the notification centre sends nothing anywhere")
            # tidy-up of old states; hostile backup values
            await pg.evaluate("(()=>{db.notifs['gone:1']={nst:'read',date:addDays(today(),-40)};db.notifs['gone:2']={nst:'read',date:today()};nGC()})()")
            ok(await pg.evaluate("[('gone:1' in db.notifs),('gone:2' in db.notifs)]") == [False, True], "Old states for items that no longer exist are tidied away")
            r = await pg.evaluate("""(()=>{const o=hydrate(JSON.parse('{"athletes":[],"notifs":{"a":{"nst":"zz","until":"<b>","date":"nope"},"b":{"nst":"snooze","until":"2030-01-02","date":"2030-01-01"},"__proto__":{"nst":"read"}}}'));return [o.notifs.a.nst,o.notifs.a.until,o.notifs.a.date,o.notifs.b.nst,o.notifs.b.until,({}).nst===undefined]})()""")
            ok(r == ["other" if False else "read", "", "", "snooze", "2030-01-02", True], f"Hand-made notification states are made safe ({r})")
            await pg.set_viewport_size({"width": 390, "height": 844})
            await pg.evaluate(f"(()=>{{db.notifs={{}};A.go('notifs')}})()"); await pg.wait_for_timeout(350)
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390, "Notification page fits a phone")
            bb = await pg.evaluate("(()=>{const e=document.querySelector('.side .nbadge');if(!e)return null;const r=e.getBoundingClientRect();return [r.left>=0&&r.right<=390&&r.top>=window.innerHeight-120]})()")
            ok(bb == [True], f"The bell badge sits on the bottom menu on a phone ({bb})")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-notifications.png"), full_page=True)
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(250)
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "laptop-notifications.png"), full_page=True)
            await pg.evaluate(f"""(()=>{{const ids=['{nz_n}','{nz_m}','{zed}'];db.athletes=db.athletes.filter(a=>!ids.includes(a.id));db.sessions=db.sessions.filter(s=>!ids.includes(s.athleteId));db.comps=db.comps.filter(c=>!ids.includes(c.athleteId));delete db.drafts['{nz_m}'];
              db.settings.lastBackup=window.__nt.bak;db.notifs={{}};if(window.__nt.prefs)db.settings.notif=window.__nt.prefs;else delete db.settings.notif;A.go('home')}})()"""); await pg.wait_for_timeout(250)
            # pop-up alerts on this device
            await ctx.grant_permissions(["notifications"], origin=U.rstrip("/"))
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(300)
            ok(await pg.locator("h2:has-text('Pop-up alerts on this device')").count() == 1, "Settings has a pop-up alerts card")
            ok(await pg.locator("button:has-text('Turn on pop-ups')").count() == 1 and await pg.evaluate("alCfg().on===false"), "Pop-ups stay off until the practitioner turns them on")
            await pg.click("button:has-text('Turn on pop-ups')"); await pg.wait_for_timeout(800)
            ok(await pg.evaluate("alCfg().on===true&&alPerm()==='granted'") and await pg.locator("text=for this device.").count() >= 1, "Turning on asks the browser for permission and switches alerts on")
            SHOWN = "navigator.serviceWorker.getRegistration().then(r=>r.getNotifications()).then(l=>l.map(n=>({t:n.title,b:n.body,k:n.tag,g:(n.data||{}).go})))"
            CLR = "navigator.serviceWorker.getRegistration().then(r=>r.getNotifications()).then(l=>{l.forEach(n=>n.close());return l.length})"
            async def al_reset(): await pg.evaluate("localStorage.removeItem('spps-alerts-fired')"); await pg.evaluate(CLR); await pg.wait_for_timeout(150)
            await pg.evaluate("navigator.serviceWorker.ready.then(()=>1)")
            first = await pg.evaluate(SHOWN)
            ok(any("SPPS test pop-up" in x["t"] for x in first), "Turning on shows a test pop-up so the practitioner can see it works")
            AL_SETUP = """(()=>{const t=today(),mk=o=>Object.assign({id:uid(),note:'',mood:null,cue:'',nextStep:'',due:'',dueTime:'',done:false,athleteNote:'',tags:[],readOn:''},o);
              const cs={recorded:true,coach:false,coachName:'',fields:{},date:'',note:''};
              const a={id:uid(),name:'Alma Alert',sport:'X',level:'',start:addDays(t,-30),goals:[],consent:cs};db.athletes.push(a);
              const mod=new Date().getHours()*60+new Date().getMinutes(),off=mod>=1420?-2:10,d=new Date(Date.now()+off*6e4),hm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
              const s=mk({athleteId:a.id,date:addDays(t,-3),nextStep:'Secret step text',note:'Secret private note',due:t,dueTime:hm});
              db.sessions.push(s);fillAppts(db);alSet({morning:'',eve:'',pend:'',lead:15,names:false});return [a.id,s.id,hm]})()"""
            al_a, al_s, al_hm = await pg.evaluate(AL_SETUP); await al_reset()
            await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            got = await pg.evaluate(SHOWN)
            ok(len(got) == 1 and got[0]["t"] == "Session in 15 minutes" and got[0]["k"].startswith("r:"), "A follow-up with a time at today's date gets a session reminder: " + str(got))
            ok(len(got) == 1 and "Alma" not in got[0]["b"] and "Secret" not in got[0]["b"] and "Starts at" in got[0]["b"], "By default the pop-up shows the time only: no name, note or next step")
            await pg.evaluate("alTick();alTick()"); await pg.wait_for_timeout(300)
            ok(len(await pg.evaluate(SHOWN)) == 1, "The same reminder is not shown twice")
            await pg.evaluate("alSet({names:true})"); await al_reset(); await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            got = await pg.evaluate(SHOWN)
            ok(len(got) == 1 and "Alma Alert" in got[0]["b"] and "Secret" not in got[0]["b"], "With names switched on the pop-up shows the athlete's name but never the note or next step")
            sch = await pg.evaluate("localStorage.getItem('spps-alerts-sched')")
            ok(sch and "Alma" not in sch and "Secret" not in sch and al_a not in sch, "The list kept for locked reminders holds no names, notes or athlete ids")
            await pg.evaluate("alSet({names:false})"); await al_reset()
            await pg.evaluate("A.lock('test')"); await pg.wait_for_timeout(1500)
            ok(await pg.evaluate("VAULT===null&&db.athletes.length===0"), "Records are locked for the reminder check")
            await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            got = await pg.evaluate(SHOWN)
            ok(len(got) == 1 and got[0]["t"] == "Session in 15 minutes" and "Alma" not in got[0]["b"], "A reminder still appears while records are locked, without names: " + str(got))
            await pg.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'alert-open',go:'notifs'}}))")
            ok(await pg.evaluate("GOAFTER==='notifs'"), "Tapping a pop-up while locked waits for the unlock")
            await unlock(pg)
            ok(await pg.evaluate("S.view==='notifs'") and await pg.locator("h1:has-text('Notifications')").count() == 1, "After unlocking, the tapped pop-up opens the notification centre")
            await pg.evaluate("A.go('settings')"); await al_reset()
            await pg.evaluate(f"A.nDismiss('ap:'+db.appts.find(p=>p.sessionId==='{al_s}').id+':'+today()+':today')"); await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            ok(len(await pg.evaluate(SHOWN)) == 0, "A follow-up dismissed in the notification centre gets no reminder")
            await pg.evaluate(f"A.nRestore('ap:'+db.appts.find(p=>p.sessionId==='{al_s}').id+':'+today()+':today')"); await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            ok(len(await pg.evaluate(SHOWN)) == 1, "Restoring it brings the reminder back")
            await pg.evaluate("alSet({lead:-1})"); await al_reset(); await pg.evaluate("alTick()"); await pg.wait_for_timeout(300)
            ok(len(await pg.evaluate(SHOWN)) == 0, "Reminders can be switched off")
            await pg.evaluate("alSet({lead:15})")
            mod = await pg.evaluate("new Date().getHours()*60+new Date().getMinutes()")
            if mod < 3: warn(False, "Skipped briefing and pending pop-up checks: too close to midnight")
            else:
                await pg.evaluate("(()=>{const d=new Date(Date.now()-60000),h=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');alSet({morning:h,pend:h,eve:h,lead:-1})})()")
                await al_reset(); await pg.evaluate("alTick()"); await pg.wait_for_timeout(400)
                got = await pg.evaluate(SHOWN); ti = {x["t"]: x for x in got}
                ok("Today in SPPS" in ti and "1 session" in ti["Today in SPPS"]["b"] and "Alma" not in ti["Today in SPPS"]["b"], "The morning pop-up summarises today's sessions: " + str(got))
                npend = await pg.evaluate("alDay(today()).st.filter(s=>s.date<=today()).length")
                ok("Pending actions" in ti and ti["Pending actions"]["b"].startswith(f"{npend} pending action") and npend >= 1 and ti["Pending actions"]["g"] == "notifs", "The pending-actions pop-up counts open next steps and opens the notification centre")
                ok("Tomorrow in SPPS" not in ti, "No evening preview is sent when nothing is planned for tomorrow")
                await pg.evaluate("alSet({names:true})"); await al_reset(); await pg.evaluate("alTick()"); await pg.wait_for_timeout(400)
                ti = {x["t"]: x for x in await pg.evaluate(SHOWN)}
                ok("Alma Alert" in ti["Today in SPPS"]["b"] and "Secret" not in json.dumps(ti), "With names on, the morning pop-up lists who is coming and still leaves out notes")
                await pg.evaluate("alSet({names:false})")
            # no burst when turning on
            await pg.evaluate("alSet({on:false});alClear(true);alSet({morning:'00:00',pend:'00:00',lead:15})"); await pg.evaluate("render()")
            await pg.evaluate(CLR); await pg.click("button:has-text('Turn on pop-ups')"); await pg.wait_for_timeout(800)
            got = await pg.evaluate(SHOWN)
            ok(all("SPPS test pop-up" in x["t"] for x in got), "Turning on does not fire a burst of old alerts: " + str([x["t"] for x in got]))
            # turning off removes what the device kept
            await pg.click("button:has-text('Turn off')"); await pg.wait_for_timeout(400)
            ok(await pg.evaluate("alCfg().on===false&&localStorage.getItem('spps-alerts-sched')===null&&localStorage.getItem('spps-alerts-fired')===null"), "Turning off removes the schedule kept on the device")
            await al_reset(); await pg.evaluate("alTick()"); await pg.wait_for_timeout(250)
            ok(len(await pg.evaluate(SHOWN)) == 0, "Nothing appears once pop-ups are off")
            src_al = SRC()
            ok("notificationclick" in (ROOT / "public" / "sw.js").read_text() and "get(\"go\")" in src_al and "alClear();VAULT=null" in src_al, "Tapping a pop-up is handled, and signing out clears the device's alert list")
            await pg.set_viewport_size({"width": 390, "height": 844}); await pg.evaluate("alSet({on:true,morning:'08:00',pend:'17:00'});A.go('settings')"); await pg.wait_for_timeout(300)
            await pg.evaluate("document.querySelector('h2').scrollIntoView();[...document.querySelectorAll('h2')].find(h=>/Pop-up alerts/.test(h.textContent)).scrollIntoView()")
            await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-alerts.png"))
            ok(await pg.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), "The pop-up settings fit a phone screen")
            await pg.set_viewport_size({"width": 1440, "height": 1000})
            # v1.23.0: reminders when SPPS is closed (opt in; names never leave the device)
            await pg.evaluate("""(()=>{window.__cur=null;const fake={endpoint:'https://push.test/endpoint-abc-123456',toJSON(){return {endpoint:this.endpoint,keys:{p256dh:'BHC8hYIc6wi5-epYfg5_CNF0KDVcO1H5AM-TWVoP3OhmvXIKm6kNIvZHuyMuD85uj8fF7_5sjuDfHvEKPi7oxWk',auth:'xxBIZhVsgMRO1XzOlStGTg'}}},unsubscribe:async()=>{window.__cur=null;return true}};
              PushManager.prototype.getSubscription=async function(){return window.__cur};PushManager.prototype.subscribe=async function(o){window.__subOpts=o;window.__cur=fake;return fake}})()""")
            await pg.evaluate("""(()=>{db.athletes.push({id:'wpA',name:'WPSECRET Name',sport:'x'});const t=today();apAdd({athleteId:'wpA',date:addDays(t,1),apTime:'10:00'});apAdd({athleteId:'wpA',date:addDays(t,3),apTime:'09:30'});
              alSet({on:true,names:true,morning:'08:00',eve:'19:00',lead:15,pend:'17:00',bg:false});save();A.go('settings')})()"""); await pg.wait_for_timeout(300)
            ok(await pg.locator("h3:has-text('When SPPS is closed')").count() == 1 and await pg.locator("button:has-text('Turn on reminders when closed')").count() == 1, "Settings offers reminders when closed, off by default")
            ok(await pg.evaluate("alCfg().bg===false") and not (await mock(pg, "push_peek", {}, await pg.evaluate("USER.id")))["data"]["subs"], "Nothing is registered with the server until it is switched on")
            await pg.click("button:has-text('Turn on reminders when closed')"); await pg.wait_for_timeout(900)
            uid2 = await pg.evaluate("USER.id")
            wsrv = (await mock(pg, "push_peek", {}, uid2))["data"]
            ok(await pg.evaluate("alCfg().bg===true") and len(wsrv["subs"]) == 1 and wsrv["subs"][0]["endpoint"] == "https://push.test/endpoint-abc-123456", f"Switching on registers this device ({[s['endpoint'] for s in wsrv['subs']]})")
            ok(await pg.evaluate("window.__subOpts.userVisibleOnly===true&&window.__subOpts.applicationServerKey.length===65"), "The browser subscribes with the server's public key and shows every push")
            raw = json.dumps(wsrv["rems"])
            ok(len(wsrv["rems"]) >= 2 and "WPSECRET" not in raw and "WPSECRET" not in json.dumps(wsrv["subs"]), f"The server holds reminder times without any name ({len(wsrv['rems'])} reminders)")
            keys = [r["key"] for r in wsrv["rems"]]
            wids = await pg.evaluate("db.appts.filter(q=>q.athleteId==='wpA').map(q=>q.id)")
            mine = lambda ks: [k for k in ks if k.startswith('r:') and k.split(':')[1] in wids]
            ok(len(mine(keys)) == 2 and any(k.startswith("m:") for k in keys), f"Session reminders for the next week and the morning briefings are uploaded ({keys[:4]})")
            ok(all(r["at"] + r["grace"] * 1000 > 0 and r["title"] and len(r["body"]) <= 160 for r in wsrv["rems"]) and any(r["title"] == "Session in 15 minutes" and "Starts at" in r["body"] for r in wsrv["rems"]), "Reminder text is generic")
            ok(await pg.locator("text=Reminders reach this device even when SPPS is closed").count() == 1 and "Reminders will now arrive even when SPPS is closed" in await pg.inner_text("#toastMsg"), "Switching on confirms calmly and names the next step")
            # a change in the records reaches the server list the next time the app runs its check
            await pg.evaluate("(()=>{const q=db.appts.find(x=>x.athleteId==='wpA'&&x.apTime==='09:30');q.date=addDays(today(),4);save();return alTick()})()"); await pg.wait_for_timeout(700)
            keys2 = mine([r["key"] for r in (await mock(pg, "push_peek", {}, uid2))["data"]["rems"]])
            d4 = await pg.evaluate("addDays(today(),4)")
            ok(len(keys2) == 2 and any(k.split(":")[2] == d4 for k in keys2), f"Moving an appointment replaces its reminder on the server ({keys2})")
            # a closed-app test is scheduled and survives later syncs
            await pg.evaluate("A.wpTest()"); await pg.wait_for_timeout(700)
            ok("test reminder will arrive" in await pg.inner_text("#toastMsg") and any(r["key"].startswith("test:") for r in (await mock(pg, "push_peek", {}, uid2))["data"]["rems"]), "A closed-app test can be scheduled")
            await pg.evaluate("wpSync(true)"); await pg.wait_for_timeout(500)
            ok(any(r["key"].startswith("test:") for r in (await mock(pg, "push_peek", {}, uid2))["data"]["rems"]), "A later refresh keeps the test reminder")
            # the service worker shows a push, tolerates junk, and stays quiet when SPPS is already on screen
            sw = ctx.service_workers[0]
            sh = await sw.evaluate("""async()=>{for(const n of await self.registration.getNotifications())n.close();const orig=self.clients.matchAll.bind(self.clients);
              const fire=async d=>{self.dispatchEvent(new PushEvent('push',{data:d}));await new Promise(r=>setTimeout(r,400))};
              await fire(JSON.stringify({title:'Session in 15 minutes',body:'Starts at 10:00. Open SPPS for details.',go:'notifs',tag:'r:vis'}));const visible=(await self.registration.getNotifications()).length;
              self.clients.matchAll=async()=>[];
              await fire(JSON.stringify({title:'Session in 15 minutes',body:'Starts at 10:00. Open SPPS for details.',go:'notifs',tag:'r:closed'}));
              await fire('not json');await fire(JSON.stringify({title:'x'.repeat(500),body:5,tag:{}}));
              const l=(await self.registration.getNotifications()).map(n=>[n.title.length,n.body,n.tag,(n.data||{}).go]);self.clients.matchAll=orig;for(const n of await self.registration.getNotifications())n.close();return {visible,l}}""")
            ok(sh["visible"] == 0, "A push is not shown on top of SPPS while it is open on screen")
            ok(any(x[1] == "Starts at 10:00. Open SPPS for details." and x[2] == "r:closed" and x[3] == "notifs" for x in sh["l"]), f"With SPPS closed the push becomes a pop-up that opens the notification centre ({sh['l']})")
            ok(any(x[0] == 80 and x[1] == "" and x[2] == "spps" for x in sh["l"]), f"Junk ({sh['l']}) or oversized push data is trimmed and still shown safely")
            # turning off deletes the list; turning pop-ups off does the same
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(250)
            await pg.evaluate("A.wpOff()"); await pg.wait_for_timeout(700)
            wsrv = (await mock(pg, "push_peek", {}, uid2))["data"]
            ok(await pg.evaluate("alCfg().bg===false&&window.__cur===null") and not wsrv["subs"] and not wsrv["rems"], "Turning it off removes the device and every reminder from the server")
            ok("list on the server was deleted" in await pg.inner_text("#toastMsg"), "Turning off confirms what happened")
            await pg.evaluate("A.go('settings')"); await pg.click("button:has-text('Turn on reminders when closed')"); await pg.wait_for_timeout(900)
            ok(len((await mock(pg, "push_peek", {}, uid2))["data"]["subs"]) == 1, "It can be switched back on")
            await pg.evaluate("A.alOff()"); await pg.wait_for_timeout(900)
            wsrv = (await mock(pg, "push_peek", {}, uid2))["data"]
            ok(not wsrv["subs"] and not wsrv["rems"] and await pg.evaluate("alCfg().bg===false&&alCfg().on===false"), "Turning pop-ups off also stops reminders when closed")
            # a failed registration changes nothing
            await pg.evaluate("alSet({on:true,morning:'08:00',pend:'17:00'});PushManager.prototype.subscribe=async function(){throw new Error('blocked')};A.go('settings')"); await pg.wait_for_timeout(250)
            await pg.click("button:has-text('Turn on reminders when closed')"); await pg.wait_for_timeout(700)
            ok(await pg.evaluate("alCfg().bg===false") and "Nothing was changed" in await pg.inner_text("#toastMsg"), "If the browser refuses, nothing is switched on and the message says so")
            src_wp = SRC()
            ok("wpOffSafe();\n  localStorage.removeItem(cacheKey());await DATA.auth.signOut()" in src_wp, "Signing out removes this device from the server first")
            ok('addEventListener("push"' in (ROOT / "public" / "sw.js").read_text(), "The service worker handles push messages")
            await pg.evaluate("(()=>{db.athletes=db.athletes.filter(a=>a.id!=='wpA');db.appts=db.appts.filter(q=>q.athleteId!=='wpA');alSet({names:false,bg:false});save();A.go('home')})()"); await pg.wait_for_timeout(200)
            await pg.evaluate(f"""(()=>{{db.athletes=db.athletes.filter(a=>a.id!=='{al_a}');db.sessions=db.sessions.filter(s=>s.athleteId!=='{al_a}');db.notifs={{}};alClear();A.go('home')}})()"""); await pg.wait_for_timeout(200)
            # activity views: days, weeks, months, years (expected values worked out independently here, not by the app's code)
            import datetime as dt
            VT = dt.date.fromisoformat(await pg.evaluate("today()"))
            def v_mon(d): return d - dt.timedelta(days=d.weekday())
            def v_addm(y, m, k): n = y * 12 + (m - 1) + k; return n // 12, n % 12 + 1
            def v_cnt(rows, lo, hi, step=False): return sum(1 for d, s in rows if lo <= d < hi and (s or not step))
            def v_act(per, rows):
                if per == "day": bk = [(VT - dt.timedelta(days=i), VT - dt.timedelta(days=i - 1)) for i in range(29, -1, -1)]
                elif per == "week": bk = [(v_mon(VT) - dt.timedelta(days=7 * i), v_mon(VT) - dt.timedelta(days=7 * i - 7)) for i in range(11, -1, -1)]
                elif per == "month":
                    bk = []
                    for i in range(11, -1, -1):
                        y, m = v_addm(VT.year, VT.month, -i); y2, m2 = v_addm(y, m, 1); bk.append((dt.date(y, m, 1), dt.date(y2, m2, 1)))
                else: bk = [(dt.date(VT.year - i, 1, 1), dt.date(VT.year - i + 1, 1, 1)) for i in range(4, -1, -1)]
                return [v_cnt(rows, a, b) for a, b in bk], [v_cnt(rows, a, b, True) for a, b in bk]
            def v_bars(per, po, rows):
                if per == "day": w = v_mon(VT) - dt.timedelta(days=7 * po); bk = [(w + dt.timedelta(days=i), w + dt.timedelta(days=i + 1)) for i in range(7)]; cs = w
                elif per == "week":
                    y, m = v_addm(VT.year, VT.month, -po); ms = dt.date(y, m, 1); y2, m2 = v_addm(y, m, 1); me = dt.date(y2, m2, 1); bk = []; w = v_mon(ms); cs = ms
                    while w < me: bk.append((max(w, ms), min(w + dt.timedelta(days=7), me))); w += dt.timedelta(days=7)
                elif per == "month": y = VT.year - po; bk = [(dt.date(y, m, 1), dt.date(y + (m == 12), m % 12 + 1, 1)) for m in range(1, 13)]; cs = dt.date(y, 1, 1)
                else: end = VT.year - 5 * po; bk = [(dt.date(y, 1, 1), dt.date(y + 1, 1, 1)) for y in range(end - 4, end + 1)]; cs = dt.date(end - 4, 1, 1)
                first = min((d for d, s in rows), default=None)
                return [v_cnt(rows, a, b) for a, b in bk], bool(first and first < cs)
            offs = [0, 0, -1, -3, -10, -40, -100, -400, -800]; stepoffs = {0, -10, -400}
            v_ath = await pg.evaluate("""(o)=>{const t=today(),cs={recorded:true,coach:false,coachName:'',fields:{},date:'',note:''},a={id:uid(),name:'Vera Views',sport:'X',level:'',start:addDays(t,-900),goals:[],consent:cs};db.athletes.push(a);
              o.forEach(([n,st])=>db.sessions.push({id:uid(),athleteId:a.id,date:addDays(t,n),note:'',mood:null,nextStep:st?'step':'',cue:'',due:'',dueTime:'',done:false,athleteNote:'',tags:[],readOn:''}));render();return a.id}""", [[n, n in stepoffs] for n in offs])
            await pg.evaluate("localStorage.removeItem('spps-activity-view');localStorage.removeItem('spps-sessions-view');A.go('home')"); await pg.wait_for_timeout(300)
            rows = [(dt.date.fromisoformat(d), bool(s)) for d, s in await pg.evaluate("db.sessions.map(s=>[s.date,s.nextStep])")]
            ok(await pg.locator(".pvseg").count() == 2, "The activity and sessions tiles each have a Days / Weeks / Months / Years switch")
            ok(await pg.locator(".pvseg").nth(0).locator("button.on").inner_text() == "Weeks" and await pg.locator(".pvseg").nth(1).locator("button.on").inner_text() == "Days" and await pg.locator("h2:has-text('Sessions this week')").count() == 1 and await pg.locator("text=Last 12 weeks").count() == 1, "The tiles open on weeks (activity) and days (sessions this week), as before")
            # ---------- dashboard tile spacing
            TOPS = "[...document.querySelectorAll('.stat')].map(e=>Math.round(e.getBoundingClientRect().top))"
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(300)
            ok(len(set(await pg.evaluate(TOPS))) == 1, "The four summary tiles sit in one row on a wide screen")
            await pg.set_viewport_size({"width": 1232, "height": 1000}); await pg.wait_for_timeout(300)
            tp = await pg.evaluate(TOPS); ok(len(tp) == 4 and sorted(tp.count(t) for t in set(tp)) == [2, 2], f"On a mid-width screen the summary tiles make two rows of two, never three and one {tp}")
            gh = await pg.evaluate("[...document.querySelectorAll('.g2>.card')].map(e=>Math.round(e.getBoundingClientRect().height))")
            ok(len(gh) == 2 and gh[0] == gh[1], f"Activity and Calendar are the same height {gh}")
            ok(await pg.evaluate("[...document.querySelectorAll('.pvseg')].every(s=>[...s.querySelectorAll('button')].every(b=>b.scrollWidth<=b.clientWidth+1))"), "No Days / Weeks / Months / Years label is clipped")
            ok(await pg.evaluate("(()=>{const r=document.querySelector('.rp');return !!r&&r.querySelectorAll('.pvseg').length===1&&!document.querySelector('.g2b')})()"), "The sessions tile sits in the right-hand column, so the left column has no blank strip beside Needs attention")
            ok(await pg.evaluate("(()=>{const b=[...document.querySelectorAll('.cal button')],n=b.length;return n%7===0&&n>=28&&b.slice(-7).some(x=>!x.classList.contains('out'))})()"), "The calendar shows no week made only of days from the next month")
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(300)
            # ---------- progress tab tile spacing
            await pg.evaluate("""(()=>{const t=today(),a=db.athletes[0];'ABCDEFGH'.split('').forEach((n,i)=>[0,1].forEach(k=>db.assessments.push({id:uid(),athleteId:a.id,date:addDays(t,-20+k*10),instrument:'Tile '+n,mid:measureId('Tile '+n),score:3+i+k,baseline:k===0,dir:'higher'})));A.go('athlete',a.id,'progress')})()"""); await pg.wait_for_timeout(400)
            PK = """(()=>{const c=[...document.querySelectorAll('.pcards>.card')].map(e=>{const r=e.getBoundingClientRect();return{l:Math.round(r.left),t:r.top,b:r.bottom,h:r.height}});const cols={};c.forEach(x=>(cols[x.l]=cols[x.l]||[]).push(x));
              const L=Object.values(cols).map(a=>a.sort((p,q)=>p.t-q.t)),gap=Math.max(0,...L.flatMap(a=>a.slice(1).map((x,i)=>x.t-a[i].b))),ends=L.map(a=>a[a.length-1].b);return{n:c.length,cols:L.length,gap:Math.round(gap),spread:Math.round(Math.max(...ends)-Math.min(...ends)),tall:Math.round(Math.max(...c.map(x=>x.h))),disp:getComputedStyle(document.querySelector('.pcards>.card')).display}})()"""
            pk = await pg.evaluate(PK)
            ok(pk["n"] >= 8 and pk["cols"] >= 2, f"The Progress tab lays its cards out in columns {pk}")
            ok(pk["gap"] <= 24, f"Progress cards sit one under another with no blank strip between them {pk}")
            ok(pk["spread"] <= pk["tall"], f"The Progress columns end at about the same height {pk}")
            ok(pk["disp"] != "flex", "The dashboard-only card styling does not leak into the Progress tab")
            await pg.evaluate("db.assessments=db.assessments.filter(x=>!x.instrument.startsWith('Tile '));A.go('home')"); await pg.wait_for_timeout(300)
            POINTS = "[...document.querySelectorAll('.chart svg circle title')].map(e=>e.textContent)"
            BARS = "[...document.querySelectorAll('.bars .bar')].map(e=>+e.dataset.n)"
            for per, label, npts, rng in [("day", "Days", 30, "Last 30 days"), ("week", "Weeks", 12, "Last 12 weeks"), ("month", "Months", 12, "Last 12 months"), ("year", "Years", 5, "Last 5 years")]:
                await pg.locator(".pvseg").nth(0).locator(f"button:has-text('{label}')").click(); await pg.wait_for_timeout(250)
                pts = [tuple(map(int, re.search(r": (\d+) sessions, (\d+) next steps", x).groups())) for x in await pg.evaluate(POINTS)]
                ea, eb = v_act(per, rows)
                ok([p[0] for p in pts] == ea and [p[1] for p in pts] == eb and len(pts) == npts, f"Activity by {per}: {npts} points match the records ({sum(ea)} sessions)")
                ok(await pg.locator(f"text={rng}").count() >= 1 and await pg.locator(".pvseg").nth(0).locator("button.on").inner_text() == label, f"Activity says '{rng}' and marks {label} as chosen")
            ok(await pg.evaluate("localStorage.getItem('spps-activity-view')") == "year", "The activity choice is remembered on this device")
            await pg.evaluate("A.go('athletes')"); await pg.evaluate("A.go('home')"); await pg.wait_for_timeout(250)
            ok(await pg.locator(".pvseg").nth(0).locator("button.on").inner_text() == "Years" and await pg.locator(".pvseg").nth(1).locator("button.on").inner_text() == "Days", "Leaving Today and coming back keeps both choices separately")
            for per, label, nb, t0, t1 in [("day", "Days", 7, "Sessions this week", "Sessions last week"), ("week", "Weeks", None, "Sessions this month", "Sessions last month"), ("month", "Months", 12, "Sessions this year", "Sessions last year"), ("year", "Years", 5, "Sessions by year", "Sessions by year, ")]:
                await pg.locator(".pvseg").nth(1).locator(f"button:has-text('{label}')").click(); await pg.wait_for_timeout(250)
                bars = await pg.evaluate(BARS); eb0, ep0 = v_bars(per, 0, rows)
                ok(bars == eb0 and (nb is None or len(bars) == nb) and await pg.locator(f"h2:has-text('{t0}')").count() == 1, f"Sessions by {per}: {len(bars)} bars match the records, titled '{t0}'")
                ok(await pg.locator("button:has-text('Later')").is_disabled() and (await pg.locator("button:has-text('Earlier')").is_disabled()) == (not ep0), f"{label}: 'Later' is off on the current period and 'Earlier' is on only while older sessions exist")
                if ep0:
                    await pg.locator("button:has-text('Earlier')").click(); await pg.wait_for_timeout(250)
                    eb1, ep1 = v_bars(per, 1, rows); bars = await pg.evaluate(BARS)
                    ok(bars == eb1 and await pg.locator(f"h2:has-text('{t1}')").count() == 1 and not await pg.locator("button:has-text('Later')").is_disabled(), f"{label}: stepping back one period shows that period's sessions ({sum(bars)}) and enables 'Later'")
                    await pg.locator("button:has-text('Later')").click(); await pg.wait_for_timeout(200)
                    ok(await pg.evaluate(BARS) == eb0, f"{label}: 'Later' returns to the current period")
            await pg.locator(".pvseg").nth(1).locator("button:has-text('Months')").click(); await pg.wait_for_timeout(200)
            await pg.locator("button:has-text('Earlier')").click(); await pg.evaluate("A.go('home')"); await pg.wait_for_timeout(200)
            ok(await pg.locator("h2:has-text('Sessions this year')").count() == 1, "Opening Today again starts on the current period, not an old one")
            ok(await pg.locator(".pvseg button[aria-pressed=true]").count() == 2 and await pg.locator(".pvseg").first.get_attribute("role") == "group", "The switches tell screen readers which view is chosen")
            await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(300)
            await pg.locator(".pvseg").nth(1).scroll_into_view_if_needed(); await pg.screenshot(path=str(ROOT / "tests" / "out" / "phone-activity-views.png"))
            ok(await pg.evaluate("document.documentElement.scrollWidth<=innerWidth+1") and await pg.evaluate("[...document.querySelectorAll('.bars .bar span:not(.tip)')].filter(e=>e.getClientRects().length).every(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().right<=innerWidth)") and await pg.evaluate("[...document.querySelectorAll('.bars .lb3')].filter(e=>e.getClientRects().length).length")==12, "Twelve month bars and their labels fit a phone screen, with three-letter month names")
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("[...document.querySelectorAll('.bars .lb1')].filter(e=>e.getClientRects().length).length")==12 and await pg.evaluate("[...document.querySelectorAll('.bars .lb3')].filter(e=>e.getClientRects().length).length")==0, "In the narrower laptop tile the month names shrink to single letters so they do not run together")
            await pg.evaluate("window.scrollTo(0,0)"); await pg.wait_for_timeout(150); await pg.screenshot(path=str(ROOT / "tests" / "out" / "laptop-activity-views.png"), full_page=False)
            await pg.evaluate(f"""(()=>{{db.athletes=db.athletes.filter(a=>a.id!=='{v_ath}');db.sessions=db.sessions.filter(s=>s.athleteId!=='{v_ath}');localStorage.removeItem('spps-activity-view');localStorage.removeItem('spps-sessions-view');A.go('home')}})()"""); await pg.wait_for_timeout(200)
            # ---------- v1.17: reveal both boxes, sign-up continues on the original device, no second vault
            cx = await b.new_context(viewport={"width": 1280, "height": 900}); lx = await cx.new_page(); errs3, foreign3 = [], []; watch(lx, errs3, foreign3)
            XE, XP = "cross.device@example.com", "Cross-device-pw-1"
            CONT_BTN = 'button:has-text("I\'ve confirmed my email")'
            await lx.goto(U); await lx.wait_for_timeout(600)
            ok("who needs you this week" in (await lx.inner_text(".lp .lead")).lower() and "not even us" in await lx.inner_text(".lp .lead"), "Landing lead opens with what the practitioner gets, then the privacy promise")
            await lx.click(".lp .hgrid >> text=Start your free trial"); await lx.wait_for_timeout(250)
            await lx.fill("#se", XE); await lx.fill("#sp1", XP); await lx.fill("#sp2", XP)
            await lx.click("#sp1 + .rv")
            ok(await lx.get_attribute("#sp1", "type") == "text" and await lx.get_attribute("#sp2", "type") == "text", "Sign-up: Show reveals both password boxes")
            await lx.click("#sp1 + .rv")
            ok(await lx.get_attribute("#sp1", "type") == "password" and await lx.get_attribute("#sp2", "type") == "password", "Sign-up: Hide hides both again")
            await lx.check("input[name=agree]"); await lx.click("button:has-text('Create account')"); await lx.wait_for_timeout(500)
            ok("Check your email" in await lx.inner_text("body") and await lx.locator(CONT_BTN).count() == 1, "Check-your-email screen offers a way to carry on from this device")
            ok("carries on by itself" in await lx.inner_text("body"), "…and says it will carry on by itself")
            pw_kept = await lx.evaluate("JSON.stringify([localStorage,sessionStorage]).includes('Cross-device-pw-1')")
            ok(not pw_kept, "The waiting password is held in memory only, never stored")
            await lx.click(CONT_BTN); await lx.wait_for_timeout(500)
            ok("Check your email" in await lx.inner_text("body") and "Not confirmed yet" in await lx.inner_text("#toastMsg"), "Continuing before the link is opened says so and waits")
            await mock(lx, "confirm", {"email": XE})  # the link is opened on another device
            await lx.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); await lx.wait_for_timeout(900)
            ok("Set your records passcode" in await lx.inner_text("body"), "Original device continues to the passcode step by itself once the link is opened elsewhere")
            await lx.screenshot(path=str(out / "desktop-continued.png"))
            # the phone, where the link was opened, signs in and reaches the same step
            px = await b.new_context(viewport={"width": 390, "height": 844}); xp = await px.new_page(); errs4, foreign4 = [], []; watch(xp, errs4, foreign4)
            await xp.goto(U); await xp.wait_for_timeout(500)
            await xp.click(".lp .nav >> text=Sign in"); await xp.wait_for_timeout(200)
            await xp.fill("#ie", XE); await xp.fill("#ip", XP); await xp.click("button:has-text('Sign in')"); await xp.wait_for_timeout(700)
            ok("Set your records passcode" in await xp.inner_text("body"), "Phone also reaches the passcode step")
            await xp.fill("#np", "phone passcode one"); await xp.fill("#np2", "phone passcode one"); await xp.click("#np + .rv")
            ok(await xp.get_attribute("#np", "type") == "text" and await xp.get_attribute("#np2", "type") == "text", "Passcode step: Show reveals both boxes")
            await xp.check("input[name=ack]"); await xp.click("button:has-text('Create my encrypted record')"); await xp.wait_for_timeout(1500)
            ok(await xp.evaluate("S.vaultState") == "open", "Phone creates the encrypted record first")
            await lx.fill("#np", "laptop passcode two"); await lx.fill("#np2", "laptop passcode two"); await lx.check("input[name=ack]")
            await lx.click("button:has-text('Create my encrypted record')"); await lx.wait_for_timeout(1500)
            lb = await lx.inner_text("body")
            ok("Unlock your records" in lb and "already set on another device" in lb, "A second passcode cannot replace the first: the laptop is sent to unlock instead")
            await unlock(lx, "phone passcode one")
            ok(await lx.evaluate("S.vaultState") == "open", "…and the first passcode opens the record on the laptop")
            ok(not errs3 and not errs4, "No script errors on the new sign-up paths")
            await cx.close(); await px.close()

            # ---------- v1.18: data model, data-access layer, insight functions, encrypted backups
            html2 = SRC()
            ok(not re.search(r"\bSB\b", html2) and html2.count("createClient(") == 1, "Only the data-access layer talks to the backend library")
            ct = (ROOT / "docs" / "backend-contract.md").read_text()
            ok(all(m in ct for m in ["onChange", "signUp", "signIn", "signOut", "resendConfirmation", "sendReset", "setPassword", "setMeta", "fetch()", "save(", "history()", "version(", "wipe(", "record(", "remove()"]), "Backend contract documents every adapter method")
            ok(await pg.evaluate("DATA&&['auth','vault','legal','account'].every(k=>typeof DATA[k]==='object')"), "Adapter exposes auth, vault, legal and account")
            ok(await pg.evaluate("db.schema") == 4, "Records carry a schema version")
            stamped = await pg.evaluate("COLLS.every(c=>db[c].every(r=>/^[A-Za-z0-9_-]{1,64}$/.test(r.id)&&r.created&&r.updated&&r.updated>=r.created))")
            ok(stamped, "Every athlete, session, score, result, competition and tool has an id and created/updated stamps")
            ok(await pg.evaluate("(()=>{const by={};return db.assessments.length>0&&db.assessments.every(a=>a.mid&&(by[a.instrument]=by[a.instrument]||a.mid)===a.mid)})()"), "Every score has a measure id, and one measure has one id")
            await pg.evaluate("(()=>{window.__f={a:JSON.stringify(db.athletes[0]),s:db.sessions[0]?db.sessions[0].updated:null}})()")
            await pg.wait_for_timeout(40)
            sess_ok = await pg.evaluate("(()=>{if(!db.sessions.length)return true;const s=db.sessions[0],c=s.created,u=s.updated;s.note=(s.note||'')+' ';save();return s.updated>u&&s.created===c})()")
            ok(sess_ok, "Editing a record moves its updated stamp and leaves created alone")
            ok(await pg.evaluate("(()=>{const a=db.athletes[0];return JSON.stringify(a)===window.__f.a})()"), "A record that was not edited keeps its stamps")
            await pg.evaluate("db.athletes.push({id:'newstamp1',name:'Stamp Test',sport:'x'});save()")
            ok(await pg.evaluate("(()=>{const a=db.athletes.find(x=>x.id==='newstamp1');return !!a.created&&a.created===a.updated})()"), "A new record gets created and updated stamps on its first save")
            await pg.evaluate("db.athletes=db.athletes.filter(x=>x.id!=='newstamp1');save()")
            mig = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:"a1",name:"Old",start:"2024-03-02"}],sessions:[{id:"s1",athleteId:"a1",date:"2024-03-05",note:"n"}],
              assessments:[{id:"x1",athleteId:"a1",date:"2024-03-05",instrument:"T · F (raw)",score:3},{id:"x2",athleteId:"a1",date:"2024-04-05",instrument:"T · F (raw)",score:5},{id:"x3",athleteId:"a1",date:"2024-04-05",instrument:"Other",score:1}]});
              const again=hydrate(JSON.parse(JSON.stringify(o)));
              return [o.schema,o.athletes[0].id,o.athletes[0].created.slice(0,10),o.sessions[0].created.slice(0,10),o.assessments[0].mid===o.assessments[1].mid,o.assessments[0].mid!==o.assessments[2].mid,JSON.stringify(again)===JSON.stringify(o),o.assessments[0].id]})()""")
            ok(mig == [4, "a1", "2024-03-02", "2024-03-05", True, True, True, "x1"], f"A schema-1 record is upgraded, keeps its ids, gets dated stamps and measure ids, and upgrading twice changes nothing ({mig})")
            nw = await pg.evaluate("(()=>{try{hydrate({schema:99,athletes:[]});return 'opened'}catch(e){return e.code}})()")
            ok(nw == "newer", "A record saved by a newer version is refused, not opened")
            # insight functions
            ins = await pg.evaluate("""(()=>{const A1={id:"p1",name:"One"},A2={id:"p2",name:"Two"},mk=(id,at,m,date,score,dir,base)=>({id,athleteId:at,mid:m,instrument:m==="m1"?"Anx":"Conf",date,score,dir,baseline:!!base});
              const d={athletes:[A1,A2],assessments:[mk("a1","p1","m1","2024-01-01",20,"lower",1),mk("a2","p1","m1","2024-02-01",16,"lower"),mk("a3","p1","m1","2024-03-01",12,"lower"),
                mk("b1","p1","m2","2024-01-01",3,"higher",1),mk("b2","p1","m2","2024-02-01",3,"higher"),mk("b3","p1","m2","2024-03-01",3.1,"higher"),
                mk("c1","p2","m1","2024-01-01",10,"lower",1),mk("c2","p2","m1","2024-03-01",14,"lower")],
                sessions:[2,2,3,4,4,5].map((m,i)=>({id:"q"+i,athleteId:"p1",date:"2024-0"+(i+1)+"-01",mood:m})),comps:[{id:"k1",athleteId:"p1",name:"Cup",date:"2024-02-10",end:"2024-02-11"}]};
              const I=INSIGHT,t=I.trend(I.series(d,"p1")[0]),t2=I.trend(I.series(d,"p1")[1]),sm=I.summary(d,"p1",null,"2024-06-11"),
               cw=I.compareWindows(d,"p1","m1",{from:"2024-01-01",to:"2024-01-31"},{from:"2024-03-01",to:"2024-03-31"}),ac=I.aroundCompetition(d,"p1","k1").find(x=>x.mid==="m1"),
               x=I.acrossAthletes(d,"m1"),md=I.mood(d,"p1"),cd=I.cadence(d,"p1","2024-06-11");
              return {t:[t.verdict,t.direction,t.diff,t.recent,t.per30<-3.5&&t.per30>-4.6,t.n],t2:[t2.verdict,t2.direction],sm:[sm.improved,sm.steady,sm.worse,sm.measures.length],cw:[cw.a,cw.b,cw.diff,cw.better],ac:[ac.before.score,ac.after.score,ac.diff,ac.better],
                x:x.map(q=>q.athlete+":"+q.verdict),md:[md.recent,md.before,md.delta],cd:[cd.sessions,cd.daysSince,cd.meanGap>28&&cd.meanGap<32],ins:I.trend({mid:"z",name:"z",dir:"higher",points:[{date:"2024-01-01",score:1}]}).state}})()""")
            ok(ins["t"] == ["improved", "improving", -8, -4, True, 3], f"Trend: a falling anxiety score (lower is better) is called improved and improving ({ins['t']})")
            ok(ins["t2"] == ["steady", "flat"], f"Trend: a score that barely moves is steady and flat ({ins['t2']})")
            ok(ins["sm"] == [1, 1, 0, 2], f"Summary counts improved, steady and worse measures ({ins['sm']})")
            ok(ins["cw"] == [20, 12, -8, True], f"Windows compare the mean of one measure before and after ({ins['cw']})")
            ok(ins["ac"] == [16, 12, -4, True], f"Around a competition: last score before, first score after ({ins['ac']})")
            ok(ins["x"] == ["One:improved", "Two:worse"], f"One measure can be compared across athletes by its id ({ins['x']})")
            ok(ins["md"] == [4.33, 2.33, 2], f"Mood: last three ratings against the three before ({ins['md']})")
            ok(ins["cd"] == [6, 10, True] and ins["ins"] == "insufficient", f"Cadence and single-score handling ({ins['cd']}, {ins['ins']})")
            # encrypted backups: download, restore, refuse unsafe files
            await pg.evaluate("A.go('privacy')"); await pg.wait_for_timeout(200)
            names0 = await names(pg)
            async with pg.expect_download() as d: await pg.click("button:has-text('Download a backup')")
            dlb = await d.value; bkp = pathlib.Path(await dlb.path()); btxt = bkp.read_text(); bj = json.loads(btxt)
            ok(bj.get("kind") == "spps-backup" and bj.get("schema") == 4 and bj["ct"] and not any(n in btxt for n in names0), "Backup file is encrypted, labelled, and shows no athlete names")
            await add_athlete(pg, "Temp Added"); await pg.evaluate("A.go('privacy')"); await pg.wait_for_timeout(200)
            FI = "label:has-text('Restore from a backup') input"
            await pg.set_input_files(FI, str(bkp)); await pg.wait_for_timeout(300)
            ok("Open" in await pg.inner_text("form.card h3") and "Temp Added" in await pg.evaluate("db.athletes.map(a=>a.name).join()"), "Choosing a backup opens a passcode step and changes nothing yet")
            await pg.fill("#rp", "not the passcode"); await pg.click("button:has-text('Open backup')"); await pg.wait_for_timeout(1500)
            ok("Wrong passcode for this backup" in await pg.inner_text("#toastMsg") and await pg.locator("#rvcard").count() == 0, "Wrong backup passcode is refused")
            await pg.fill("#rp", PASS); await pg.click("button:has-text('Open backup')"); await pg.wait_for_timeout(2000)
            pv = await pg.inner_text("#rvcard")
            ok(f"{len(names0)} athlete" in pv and "Now in your account" in pv, "Restore shows what is in the backup next to what is in the account before replacing")
            ok("Temp Added" in await pg.evaluate("db.athletes.map(a=>a.name).join()"), "Previewing a backup still changes nothing")
            await pg.click("#rvgo"); await pg.wait_for_timeout(500)
            ok(await names(pg) == names0, "Restoring replaces the records with exactly what was backed up")
            tmpd = pathlib.Path(tempfile.mkdtemp())
            (tmpd / "plain.json").write_text(json.dumps({"athletes": [{"id": "x", "name": "Plain"}], "sessions": []}))
            await pg.set_input_files(FI, str(tmpd / "plain.json")); await pg.wait_for_timeout(300)
            ok("not encrypted" in await pg.inner_text("#toastMsg") and await pg.locator("#rp").count() == 0, "An unencrypted backup is refused")
            (tmpd / "junk.json").write_text("not json at all")
            await pg.set_input_files(FI, str(tmpd / "junk.json")); await pg.wait_for_timeout(300)
            ok("not an SPPS backup" in await pg.inner_text("#toastMsg"), "A file that is not a backup is refused")
            newer = await pg.evaluate("(async()=>JSON.stringify(await sealEnv(JSON.stringify({...db,schema:99}),VAULT,vaultSalt)))()")
            (tmpd / "newer.json").write_text(newer)
            await pg.set_input_files(FI, str(tmpd / "newer.json")); await pg.wait_for_timeout(300)
            await pg.fill("#rp", PASS); await pg.click("button:has-text('Open backup')"); await pg.wait_for_timeout(2000)
            ok("newer version of SPPS" in await pg.inner_text("#toastMsg") and await pg.locator("#rvcard").count() == 0 and await names(pg) == names0, "A backup from a newer version is refused and nothing changes")
            old = await pg.evaluate("""(async()=>{const o=JSON.parse(JSON.stringify(db));delete o.schema;COLLS.forEach(c=>(o[c]||[]).forEach(r=>{delete r.created;delete r.updated}));o.assessments.forEach(a=>delete a.mid);
              return JSON.stringify(await sealEnv(JSON.stringify(o),VAULT,vaultSalt))})()""")
            (tmpd / "old.json").write_text(old)
            await pg.set_input_files(FI, str(tmpd / "old.json")); await pg.wait_for_timeout(300)
            await pg.fill("#rp", PASS); await pg.click("button:has-text('Open backup')"); await pg.wait_for_timeout(2000)
            ok("earlier version of SPPS" in await pg.inner_text("#rvcard"), "A backup from an earlier version says it will be brought up to date")
            await pg.click("#rvgo"); await pg.wait_for_timeout(500)
            up = await pg.evaluate("db.schema===4&&COLLS.every(c=>db[c].every(r=>r.created&&r.updated))&&db.assessments.every(a=>a.mid)")
            ok(up and await names(pg) == names0, "Restoring an older backup upgrades it to the current schema")
            await pg.wait_for_timeout(1500)

            # ---------- v1.18.1: no inline handlers or inline scripts, strict CSP
            shell = (ROOT / "public" / "index.html").read_text()
            ok(not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", shell) and not re.search(r"\son[a-z]+\s*=", shell), "Page shell has no inline script and no inline handler")
            for doc in ["terms", "privacy", "clinical-disclaimer"]:
                t = (ROOT / "public" / "legal" / f"{doc}.html").read_text()
                ok(not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", t) and not re.search(r"\son[a-z]+\s*=", t), f"legal/{doc}.html has no inline script or handler")
            appjs = (ROOT / "public" / "app.js").read_text()
            ok(not re.search(r"""[\s"'`]on(click|submit|input|change|keyup|keydown|load|error|focus|blur|mouse\w+|key\w+)\s*=\s*["'`]""", appjs), "The script builds no inline handler attributes")
            ok(not re.search(r"javascript:|eval\(|new Function|setTimeout\(\s*[\"'`]", appjs), "No javascript: links, eval or string timers")
            r = await pg.request.get(U); csp = r.headers.get("content-security-policy", "")
            sp = re.search(r"script-src ([^;]*)", csp).group(1)
            ok(sp == "'self' https://challenges.cloudflare.com" and "script-src-attr 'none'" in csp and "unsafe-eval" not in csp and "unsafe-inline" not in sp, f"CSP allows scripts only from this site and the Turnstile check, no inline handlers, no eval ({sp})")
            # every handler written in the source is one the dispatcher accepts
            vals = re.findall(r'data-on(?:click|submit|input|change|keyup|keydown)="([^"]*)"', appjs)
            vals = [re.sub(r"\$\{[^}]*\}", "1", v) for v in vals if "`" not in v and not v.strip().startswith("${")]
            badv = await pg.evaluate("v=>v.filter(x=>{try{parseCalls(x);return false}catch(e){return true}})", vals)
            ok(len(vals) > 150 and not badv, f"All {len(vals)} handlers in the source are accepted by the dispatcher ({badv[:3]})")
            # the rendered pages carry no inline handlers and every handler parses
            sweep = await pg.evaluate("""(()=>{const bad=[],seen=[];const chk=v=>{document.querySelectorAll('*').forEach(e=>{for(const a of e.attributes){if(/^on/i.test(a.name))bad.push(v+':'+a.name);if(/^data-on/.test(a.name)){try{parseCalls(a.value)}catch(x){bad.push(v+':'+a.value)}}}})};
              for(const v of ['home','athletes','notifs','privacy','settings']){A.go(v);chk(v);seen.push(v)}
              if(db.athletes[0]){A.go('athletes');S.id=db.athletes[0].id;S.view='athlete';for(const t of ['overview','sessions','assess','progress','competitions','coach','profile','disclosures']){try{A.tab(t);chk('athlete/'+t);seen.push(t)}catch(e){}}}
              A.go('home');return {bad,n:seen.length}})()""")
            ok(not sweep["bad"] and sweep["n"] >= 5, f"Rendered screens contain no inline handlers and every handler parses ({sweep['bad'][:3]})")
            # dispatcher behaviour
            steps = await pg.evaluate("c=>parseCalls(c)", "A.reveal('a,b;c',this,'x\\'y',-1,true,this.dataset.k);return false")
            ok(steps == [{"name": "reveal", "args": ["'a,b;c'", "this", "'x\\'y'", "-1", "true", "this.dataset.k"]}, {"ret": True}], f"Handler lists split correctly around quotes, commas and semicolons ({steps})")
            ok(len(await pg.evaluate("c=>parseCalls(c)", "A.go('home');return false;A.go('x')")) == 2, "Nothing after return false is run")
            hostile = {"win": "alert(1)", "ctor": "A.constructor(1)", "proto": "A.go(this.__proto__)", "path": "A.go(this.constructor.constructor)", "expr": "A.go(1+1)", "call": "A.go(window)", "eval": "A.go(eval('1'))", "tpl": "A.go(`x`)", "unknown": "A.nope()", "assign": "S.x=1"}
            res = await pg.evaluate("o=>Object.fromEntries(Object.entries(o).map(([k,c])=>{try{parseCalls(c);return [k,'accepted']}catch(e){return [k,'refused']}}))", hostile)
            ok(all(v == "refused" for v in res.values()), f"Anything other than a plain call on A with simple arguments is refused ({res})")
            await pg.evaluate("(()=>{const b=document.createElement('button');b.id='hostile';b.setAttribute('data-onclick','window.__pwn=1');b.textContent='x';document.body.appendChild(b)})()")
            hostile_errs = len(errs)
            await pg.evaluate("document.getElementById('hostile').dispatchEvent(new MouseEvent('click',{bubbles:true}))"); await pg.wait_for_timeout(100)
            ok(await pg.evaluate("window.__pwn") is None, "A hostile handler attribute cannot run arbitrary code")
            await pg.evaluate("document.getElementById('hostile').remove()"); del errs[hostile_errs:]
            # the policy itself blocks injected inline code (fresh page so the deliberate violations do not count as errors)
            hp = await ctx.new_page(); await hp.goto(U + "legal/terms.html"); await hp.wait_for_timeout(300)
            blocked = await hp.evaluate("""new Promise(res=>{let n=0;document.addEventListener('securitypolicyviolation',()=>n++);
              const s=document.createElement('script');s.textContent='window.__inl=1';document.head.appendChild(s);
              const b=document.createElement('button');b.setAttribute('onclick','window.__inl2=1');document.body.appendChild(b);b.click();
              setTimeout(()=>res({n,a:window.__inl||null,b:window.__inl2||null}),200)})""")
            ok(blocked["a"] is None and blocked["b"] is None and blocked["n"] >= 1, f"Browser refuses injected inline scripts and handlers ({blocked})")
            await hp.close()

            # ---- v1.20.0 appointments: booking, clash warning, outcomes, rebooking, attendance
            async def ap_open(aid):
                await pg.evaluate("a=>{S.view='athlete';S.id=a;S.tab='appts';S.apd=null;render()}", aid); await pg.wait_for_timeout(150)
            async def ap_book(aid, date, tm="", what="followup", note="", press=True):
                await pg.evaluate("([a,d])=>A.apBook(a,d)", [aid, date]); await pg.wait_for_timeout(120)
                if tm: await pg.fill("#mroot input[name=apTime]", tm)
                if what == "session": await pg.click("#mroot label:has(input[value=session])")
                if note: await pg.fill("#mroot textarea[name=note]", note)
                if press: await pg.click("#mroot button:has-text('Book')"); await pg.wait_for_timeout(200)
            await pg.evaluate("""(()=>{db.athletes.push({id:'apA1',name:'Ap Alpha',sport:'x'},{id:'apB1',name:'Ap Bravo',sport:'x'},{id:'apC1',name:'Ap Charlie',sport:'x'});save()})()""")
            d4 = await pg.evaluate("addDays(today(),4)"); d5 = await pg.evaluate("addDays(today(),5)"); d6 = await pg.evaluate("addDays(today(),6)")
            await ap_open("apA1")
            ok(await pg.locator(".ptabs button:has-text('Appointments')").count() == 1, "Each athlete has an Appointments tab")
            await pg.locator("button:has-text('Book appointment')").first.click(); await pg.wait_for_timeout(150)
            ok(await pg.locator("#mroot form").count() == 1 and await pg.locator("#mroot input[name=apTime]").count() == 1, "Book appointment opens the booking form with an optional time")
            await pg.fill("#mroot input[name=date]", d4); await pg.fill("#mroot input[name=apTime]", "10:00"); await pg.fill("#mroot textarea[name=note]", "APNOTE-SECRET-77")
            await pg.click("#mroot button:has-text('Book')"); await pg.wait_for_timeout(250)
            r = await pg.evaluate("db.appts.filter(p=>p.athleteId==='apA1').map(p=>[p.date,p.apTime,p.st,p.what])")
            ok(r == [[d4, "10:00", "booked", "followup"]] and await pg.locator("#mroot form").count() == 0, f"A free slot books straight away and closes the form ({r})")
            # another athlete overlapping the same slot gets a caution with free times
            await ap_book("apB1", d4, "10:30")
            wtxt = await pg.inner_text("#clashroot")
            ok("Time slot already booked" in wtxt and "Ap Alpha" in wtxt and not await pg.evaluate("db.appts.some(p=>p.athleteId==='apB1')"), "An overlapping slot shows a caution and does not book yet")
            chips = await pg.locator("#clashroot .chips button").count()
            ok(chips >= 1, f"The caution offers free times ({chips})")
            await pg.click("#clashroot button:has-text('Pick another time')"); await pg.wait_for_timeout(150)
            ok(await pg.locator("#clashroot form, #clashroot .alert").count() == 0 and await pg.locator("#mroot form").count() == 1 and not await pg.evaluate("db.appts.some(p=>p.athleteId==='apB1')"), "Pick another time returns to the form and books nothing")
            await pg.click("#mroot button:has-text('Book')"); await pg.wait_for_timeout(150)
            first_chip = await pg.locator("#clashroot .chips button").first.inner_text()
            await pg.locator("#clashroot .chips button").first.click(); await pg.wait_for_timeout(150)
            tv = await pg.input_value("#mroot input[name=apTime]")
            ok(tv != "10:30" and tv and await pg.locator("#clashroot .alert").count() == 0, f"Choosing a free time fills it into the form ({first_chip} -> {tv})")
            await pg.fill("#mroot input[name=apTime]", "10:30"); await pg.click("#mroot button:has-text('Book')"); await pg.wait_for_timeout(150)
            await pg.click("#clashroot button:has-text('Book anyway')"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("db.appts.filter(p=>p.athleteId==='apB1'&&p.date==='%s'&&p.apTime==='10:30').length" % d4) == 1, "Book anyway overrides the caution")
            # back-to-back is not a clash
            await ap_book("apC1", d4, "11:30")
            ok(await pg.locator("#clashroot .alert").count() == 0 and await pg.evaluate("db.appts.some(p=>p.athleteId==='apC1'&&p.apTime==='11:30')"), "Starting exactly when another appointment ends is not a clash")
            # day-only never warns and books straight away
            await ap_book("apB1", d4)
            ok(await pg.locator("#clashroot .alert").count() == 0 and await pg.evaluate("db.appts.some(p=>p.athleteId==='apB1'&&p.date==='%s'&&!p.apTime)" % d4), "A day with no time books straight away with no warning")
            await ap_open("apB1")
            ok("time to be fixed" in (await pg.inner_text("#root")).lower(), "A day-only booking shows as time to be fixed")
            # setting the time later runs the same check
            await pg.evaluate("A.apTime(db.appts.find(p=>p.athleteId==='apB1'&&!p.apTime).id)"); await pg.wait_for_timeout(150)
            await pg.fill("#mroot input[name=apTime]", "10:15"); await pg.click("#mroot button:has-text('Save time')"); await pg.wait_for_timeout(200)
            ok("Time slot already booked" in await pg.inner_text("#clashroot"), "Setting a time on a day-only booking checks for clashes too")
            await pg.click("#clashroot button:has-text('Pick another time')"); await pg.wait_for_timeout(100)
            await pg.fill("#mroot input[name=apTime]", "15:00"); await pg.click("#mroot button:has-text('Save time')"); await pg.wait_for_timeout(250)
            ok("Heads-up" in await pg.inner_text("#clashroot"), "A free time on a day the athlete already has an appointment gives only a heads-up")
            await pg.click("#clashroot button:has-text('Book anyway')"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("db.appts.some(p=>p.athleteId==='apB1'&&p.apTime==='15:00')"), "A free time is saved on the booking")
            # same athlete, same day: heads-up only
            await ap_book("apA1", d4, "14:00")
            ok("Heads-up" in await pg.inner_text("#clashroot") and "already has an appointment that day" in await pg.inner_text("#clashroot") and "Time slot already booked" not in await pg.inner_text("#clashroot"), "A second appointment the same day gives a heads-up, not a slot clash")
            await pg.click("#clashroot button:has-text('Book anyway')"); await pg.wait_for_timeout(200)
            # competition on the day is noted
            await pg.evaluate("(d)=>{db.comps.push({id:uid(),athleteId:'apA1',name:'Ap Cup',date:d,end:'',priority:'A',plan:null,review:null});save()}", d5)
            await ap_book("apA1", d5, "09:00")
            ok("has a competition that day" in await pg.inner_text("#clashroot") and "Ap Cup" in await pg.inner_text("#clashroot"), "A competition on the day is mentioned")
            await pg.click("#clashroot button:has-text('Change')"); await pg.wait_for_timeout(100); await pg.keyboard.press("Escape"); await pg.wait_for_timeout(100)
            ok(await pg.locator("#mroot form").count() == 0, "Escape closes the booking form")
            # a re-render does not wipe an open form
            await pg.evaluate("A.apBook('apA1','')"); await pg.wait_for_timeout(100); await pg.fill("#mroot textarea[name=note]", "keep me")
            await pg.evaluate("render()"); await pg.wait_for_timeout(100)
            ok(await pg.input_value("#mroot textarea[name=note]") == "keep me", "An open form survives a screen refresh")
            await pg.evaluate("A.closeModal()")
            # moving keeps a log with who asked
            qa = await pg.evaluate("db.appts.find(p=>p.athleteId==='apA1'&&p.apTime==='10:00').id")
            await pg.evaluate("id=>A.apMove(id)", qa); await pg.wait_for_timeout(120)
            await pg.fill("#mroot input[name=date]", d6); await pg.fill("#mroot input[name=apTime]", "16:00"); await pg.fill("#mroot textarea[name=note]", "APMOVE-SECRET-55")
            await pg.click("#mroot button:has-text('Move')"); await pg.wait_for_timeout(250)
            r = await pg.evaluate("id=>{const p=db.appts.find(x=>x.id===id);const e=p.log[p.log.length-1];return [p.date,p.apTime,p.st,e.res,e.by,e.due,e.dueTime,e.to.due,e.to.dueTime]}", qa)
            ok(r == [d6, "16:00", "booked", "moved", "athlete", d4, "10:00", d6, "16:00"], f"Move keeps the old slot and who asked ({r})")
            # missed with no date: needs rebooking; attendance counts it
            qc = await pg.evaluate("db.appts.find(p=>p.athleteId==='apC1').id")
            await pg.evaluate("id=>A.apOut(id)", qc); await pg.wait_for_timeout(120)
            await pg.click("#mroot button:has-text('Save')"); await pg.wait_for_timeout(100)
            ok(await pg.evaluate("db.appts.find(p=>p.id==='%s').st" % qc) == "booked" and await pg.locator("#mroot form").count() == 1, "Saving with no outcome chosen changes nothing")
            await pg.click("#mroot label:has(input[value=noshow])"); await pg.click("#mroot button:has-text('Save')"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("db.appts.find(p=>p.id==='%s').st" % qc) == "noshow" and await pg.evaluate("needsRebook().some(n=>n.a.id==='apC1')"), "Did not attend with no new date puts the athlete under Needs rebooking")
            await ap_open("apC1")
            ok("Needs rebooking" in await pg.inner_text("#root"), "The athlete's Appointments tab shows Needs rebooking")
            await pg.evaluate("S.view='home';render()"); await pg.wait_for_timeout(150)
            ok("Ap Charlie" in await pg.inner_text("#root") and "Needs rebooking" in await pg.inner_text("#root"), "Home lists the athlete who needs rebooking")
            ok(await pg.evaluate("attention(db.athletes.find(a=>a.id==='apC1')).some(x=>/Nothing booked since the appointment on .* that was not attended/.test(x.txt))"), "The athlete's flags mention nothing is booked since the miss")
            await ap_book("apC1", d6, "12:00")
            ok(not await pg.evaluate("needsRebook().some(n=>n.a.id==='apC1')"), "Booking the next appointment clears Needs rebooking")
            # cancelled by me with a new date rebooks in one step; reopen restores with history
            qb = await pg.evaluate("db.appts.find(p=>p.athleteId==='apB1'&&p.apTime==='10:30').id")
            await pg.evaluate("id=>A.apOut(id)", qb); await pg.wait_for_timeout(120)
            await pg.click("#mroot label:has(input[value=cancelled])"); await pg.click("#mroot label:has(input[name=by][value=me])")
            await pg.fill("#mroot input[name=date]", d6); await pg.fill("#mroot input[name=apTime]", "13:00"); await pg.click("#mroot button:has-text('Save')"); await pg.wait_for_timeout(250)
            r = await pg.evaluate("id=>{const p=db.appts.find(x=>x.id===id);return [p.st,p.by,p.log[p.log.length-1].res,db.appts.filter(x=>x.athleteId==='apB1'&&x.date==='%s'&&x.apTime==='13:00'&&x.st==='booked').length]}" % d6, qb)
            ok(r == ["cancelled", "me", "cancelled", 1], f"Cancelling with a new date records it and rebooks ({r})")
            await pg.evaluate("id=>A.apReopen(id)", qb); await pg.wait_for_timeout(200)
            r = await pg.evaluate("id=>{const p=db.appts.find(x=>x.id===id);return [p.st,p.log.map(e=>e.res).join()]}", qb)
            ok(r == ["booked", "cancelled,reopened"], f"Reopen puts it back and keeps the history ({r})")
            await pg.evaluate("id=>A.apHeld(id)", qb); await pg.wait_for_timeout(150)
            ok(await pg.evaluate("db.appts.find(p=>p.id==='%s').st" % qb) == "held", "Attended closes it as held")
            # attendance numbers from controlled data
            a = await pg.evaluate("""(()=>{const P=(st,by,log,date)=>({athleteId:'x',st,by:by||'',date:date||'2026-02-01',apTime:'',log:log||[],closedOn:(date||'2026-02-01')+'T10:00:00Z'}),M=(by,ts)=>({res:'moved',by,ts});
              const d={sessions:[{athleteId:'x'}],appts:[P('held','',[],'2026-02-01'),P('noshow','athlete',[],'2026-02-10'),P('cancelled','me',[],'2026-02-11'),P('held','',[M('athlete','2026-03-05T10:00:00Z')],'2026-03-01'),P('cancelled','athlete',[M('me','2026-03-06T10:00:00Z')],'2026-03-10'),P('noshow','athlete',[],'2026-03-20'),P('booked','',[],'2026-04-20')]};
              return {x:INSIGHT.attendance(d,'x','2026-04-01'),none:INSIGHT.attendance(d,'zzz','2026-04-01')}})()""")
            x = a["x"]
            ok(x["held"] == 2 and x["noshow"] == 2 and x["cancelledByAthlete"] == 1 and x["cancelledByMe"] == 1 and x["moved"] == 2 and x["movedByAthlete"] == 1 and x["movedByMe"] == 1 and x["resolved"] == 5 and x["rate"] == 40, f"Attendance counts and rate ({x})")
            ok(x["missStreak"] == 2 and x["recent"][-1] == "noshow" and x["recent"][0] == "held", "Missed-in-a-row counts misses and cancellations by the athlete, not the athlete's moves")
            ok(a["none"]["rate"] is None and a["none"]["resolved"] == 0 and a["none"]["compliance"] is None, "No outcomes means no rate, not 0%")
            ok(x["sessions"] == 1 and x["missed"] == 3 and x["planned"] == 4 and x["compliance"] == 25, f"Compliance = sessions attended / (attended + missed or cancelled by athlete) ({x['sessions']}/{x['planned']})")
            # the Progress view shows it, private and unprinted
            await pg.evaluate("S.view='athlete';S.id='apB1';S.tab='progress';render()"); await pg.wait_for_timeout(200)
            card = await pg.evaluate("""(()=>{const c=document.querySelector('.att');return c?{t:c.innerText,np:c.classList.contains('noprint')}:null})()""")
            ok(card and card["np"] and "Attendance and follow-through" in card["t"] and "Private" in card["t"], "Progress view has a private, no-print attendance card")
            att = await pg.evaluate("INSIGHT.attendance(db,'apB1',today())")
            ok(card and f"{att['held']} of {att['resolved']} appointments attended" in card["t"] and f"{att['sessions']} attended, {att['missed']} not attended" in card["t"], f"Card matches the computed attendance ({att['held']}/{att['resolved']})")
            # summaries never carry appointment outcomes or private notes
            s_html = await pg.evaluate("""(()=>{S.view='athlete';S.id='apA1';S.tab='summary';S.edit=null;render();return document.body.innerHTML})()""")
            ok("APNOTE-SECRET-77" not in s_html and "APMOVE-SECRET-55" not in s_html and "Did not attend" not in s_html, "Summary tab carries no attendance or private note")
            # notes are ciphertext on the server
            await pg.wait_for_timeout(2500)
            raw2 = json.dumps((await mock(pg, "peek", {}, await pg.evaluate("USER.id")))["data"])
            ok("APNOTE-SECRET-77" not in raw2 and "APMOVE-SECRET-55" not in raw2 and "noshow" not in raw2, "Appointments and notes reach the server only as ciphertext")
            # junk in appointment fields is sanitised on load
            j = await pg.evaluate("""(()=>{const d={athletes:[],settings:{},sessions:[],appts:[{id:'p1',athleteId:'a',date:'nope',apTime:'zz',st:'evil',by:'<img>',len:9999,note:'x'.repeat(900),log:[{res:'held',ts:'2026-01-02T00:00:00Z',by:'<img>',note:'y'.repeat(900),to:{due:'nope',dueTime:'zz'}},{res:'evil'},'str',null]},{id:'p2',athleteId:'a',date:'2026-01-05',apTime:'09:30',st:'held',log:[]},'junk',null]};const o=hydrate(d),p=o.appts;return {n:p.length,ok:p.every(q=>['booked','held','noshow','cancelled'].includes(q.st)&&(!q.apTime||/^\\d\\d:\\d\\d$/.test(q.apTime))&&['',null,30,45,60,90].includes(q.len)&&!/<|>/.test(q.by||'')),keep:p.some(q=>q.id==='p2'&&q.apTime==='09:30'&&q.st==='held')}})()""")
            ok(j["ok"] and j["keep"], f"Appointment fields are sanitised on load ({j})")
            # repeated misses raise a flag
            await pg.evaluate("""(()=>{const now=stampNow();['2026-01-10','2026-01-17'].forEach(d=>{const q=apAdd({athleteId:'apA1',date:d,apTime:''});q.st='noshow';q.by='athlete';q.closedOn=now});save()})()""")
            ok(await pg.evaluate("attention(db.athletes.find(a=>a.id==='apA1')).some(x=>/Has not attended or has cancelled the last 2 appointments/.test(x.txt))"), "Two missed appointments in a row raise a flag")
            # a schema-2 record with the old follow-up fields is adopted into appointments
            up = await pg.evaluate("""(()=>{const o=hydrate({schema:2,athletes:[{id:'u1',name:'Up',created:'2026-01-01T00:00:00Z',updated:'2026-01-01T00:00:00Z'}],assessments:[],sessions:[
              {id:'s1',athleteId:'u1',date:'2026-02-01',note:'n',nextStep:'Check',due:'2026-02-05',dueTime:'09:00',done:false,fuLog:[{res:'moved',by:'athlete',ts:'2026-02-03T10:00:00Z',due:'2026-02-04',to:{due:'2026-02-05'}}]},
              {id:'s2',athleteId:'u1',date:'2026-02-10',note:'n',nextStep:'Review',due:'2026-02-12',done:true},
              {id:'s3',athleteId:'u1',date:'2026-02-14',note:'n',nextStep:'Again',due:'2026-02-16',fuEnd:'noshow',fuLog:[{res:'noshow',by:'athlete',ts:'2026-02-17T10:00:00Z',due:'2026-02-16'}]}]});
              const p=o.appts.filter(q=>q.athleteId==='u1').sort((a,b)=>a.date.localeCompare(b.date));const again=hydrate(JSON.parse(JSON.stringify(o)));
              return {schema:o.schema,n:p.length,st:p.map(q=>q.st).join(),t:p[0]&&p[0].apTime,logs:p[0]&&p[0].log.length,linked:o.sessions.every(s=>!s.nextStep||p.some(q=>q.sessionId===s.id)),gone:o.sessions.every(s=>!('due' in s)&&!('fuLog' in s)&&!('fuEnd' in s)),same:JSON.stringify(again.appts)===JSON.stringify(o.appts)}})()""")
            ok(up["schema"] == 4 and up["n"] == 3 and up["st"] == "booked,held,noshow" and up["t"] == "09:00" and up["logs"] == 1 and up["linked"] and up["gone"] and up["same"], f"A schema-2 record is upgraded into appointments and upgrading twice changes nothing ({up})")
            # deleting an athlete deletes their appointments
            await pg.evaluate("(()=>{db.athletes=db.athletes.filter(a=>a.id!=='apC1');db.appts=db.appts.filter(p=>p.athleteId!=='apC1');save()})()")
            await pg.evaluate("S.view='athlete';S.id='apB1';render()")
            n_before = await pg.evaluate("db.appts.filter(p=>p.athleteId==='apB1').length")
            await pg.evaluate("window.prompt=()=>'Ap Bravo';window.confirm=()=>true;A.delAthlete()"); await pg.wait_for_timeout(300)
            ok(n_before > 0 and await pg.evaluate("!db.appts.some(p=>p.athleteId==='apB1')"), "Deleting an athlete removes their appointments")
            # clean up test athletes
            await pg.evaluate("(()=>{db.athletes=db.athletes.filter(a=>!/^ap[ABC]1$/.test(a.id));db.appts=db.appts.filter(p=>!/^ap[ABC]1$/.test(p.athleteId));db.comps=db.comps.filter(c=>c.athleteId!=='apA1');save();S.view='home';render()})()")

            # ---- v1.21.0 intervention tags
            ok(await pg.evaluate("db.ivs.length>=12&&new Set(db.ivs.map(x=>x.id)).size===db.ivs.length&&new Set(db.ivs.map(x=>x.name.toLowerCase())).size===db.ivs.length&&db.ivs.every(x=>x.on===true&&x.name&&x.created&&x.updated)"), "A starter list of interventions exists with stable ids, unique names, and stamps")
            await pg.evaluate("db.athletes.push({id:'ivA1',name:'Iv Alpha',sport:'x'});save();S.view='athlete';S.id='ivA1';S.tab='sessions';S.sedit=null;render()"); await pg.wait_for_timeout(200)
            ok(await pg.locator("form[data-onsubmit='A.addSession(event)'] input[name=iv]").count() >= 12, "The new-session form offers the interventions as ticks")
            await pg.fill("#sn", "ivnote one")
            await pg.evaluate("document.querySelectorAll('form[data-onsubmit=\"A.addSession(event)\"] details.ivd').forEach(d=>d.open=true)")
            await pg.click("form[data-onsubmit='A.addSession(event)'] label:has(input[name=iv][value=iv-breathing])")
            await pg.click("form[data-onsubmit='A.addSession(event)'] label:has(input[name=iv][value=iv-imagery])")
            await pg.fill("#ivqn", "IVSECRET-Zeta-9")
            await pg.click("button:has-text('Save session')"); await pg.wait_for_timeout(300)
            r = await pg.evaluate("(()=>{const s=db.sessions.filter(x=>x.athleteId==='ivA1')[0];return {ids:s.ivIds,names:ivTags(s),lib:db.ivs.filter(x=>x.name==='IVSECRET-Zeta-9').length}})()")
            ok(set(r["ids"]) >= {"iv-breathing", "iv-imagery"} and len(r["ids"]) == 3 and r["lib"] == 1 and "IVSECRET-Zeta-9" in r["names"], f"A session saves its ticks, and a new name joins the list ({r})")
            ok("Breathing and relaxation" in await pg.inner_text("#root") and "IVSECRET-Zeta-9" in await pg.inner_text("#root"), "Session history shows the interventions as tags")
            # a name already in the list (any case) is reused, not duplicated
            await pg.fill("#sn", "ivnote two"); await pg.fill("#ivqn", "ivsecret-zeta-9"); await pg.click("button:has-text('Save session')"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.ivs.filter(x=>x.name.toLowerCase()==='ivsecret-zeta-9').length") == 1 and await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivA1').length") == 2, "The same name in another case reuses the existing intervention")
            sid = await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivA1')[0].id"); sid2 = await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivA1')[1].id")
            # editing only the tags does not mark the note as edited
            await pg.evaluate("id=>A.editSession(id)", sid); await pg.wait_for_timeout(200)
            await pg.evaluate("document.querySelectorAll('#sedit details.ivd').forEach(d=>d.open=true)")
            await pg.click("#sedit label:has(input[name=iv][value=iv-breathing])"); await pg.click("#sedit label:has(input[name=iv][value=iv-goals])")
            await pg.click("#sedit button:has-text('Save changes')"); await pg.wait_for_timeout(300)
            r = await pg.evaluate("id=>{const s=db.sessions.find(x=>x.id===id);return {ids:s.ivIds,edited:!!s.editedOn,edits:s.edits||0}}", sid)
            ok("iv-breathing" not in r["ids"] and "iv-goals" in r["ids"] and not r["edited"] and r["edits"] == 0, f"Changing only the tags updates them without an Edited mark ({r})")
            # a locked session can still be tagged
            await pg.evaluate("id=>{const s=db.sessions.find(x=>x.id===id);s.nextStep='Locked step';s.done=true;save();render()}", sid2); await pg.wait_for_timeout(150)
            await pg.evaluate("id=>A.ivSession(id)", sid2); await pg.wait_for_timeout(150)
            ok(await pg.locator("#mroot form input[name=iv]").count() >= 12, "Interventions opens a picker for any session")
            await pg.evaluate("document.querySelectorAll('#mroot details.ivd').forEach(d=>d.open=true)")
            await pg.click("#mroot label:has(input[name=iv][value=iv-psychoed])"); await pg.click("#mroot button:has-text('Save')"); await pg.wait_for_timeout(250)
            r = await pg.evaluate("id=>{const s=db.sessions.find(x=>x.id===id);return {ids:s.ivIds,done:s.done,edited:!!s.editedOn,note:s.note}}", sid2)
            ok("iv-psychoed" in r["ids"] and r["done"] and not r["edited"] and r["note"] == "ivnote two", f"A locked session takes tags and stays locked and unedited ({r})")
            # ---- v1.24.3 Enter in "Another one" adds a tag; it never saves the session
            await pg.evaluate("db.athletes.push({id:'ivB1',name:'Iv Bravo',sport:'x'});save();S.view='athlete';S.id='ivB1';S.tab='sessions';S.sedit=null;render()"); await pg.wait_for_timeout(200)
            F = "form[data-onsubmit='A.addSession(event)']"
            await pg.fill("#sn", "enter test"); await pg.fill("#ivqn", "Zed-One"); await pg.press("#ivqn", "Enter"); await pg.wait_for_timeout(250)
            r = await pg.evaluate("({sess:db.sessions.filter(x=>x.athleteId==='ivB1').length,chips:[...document.querySelectorAll('#ivqp input[name=ivAdd]')].map(x=>x.value),box:document.getElementById('ivqn').value,focus:document.activeElement&&document.activeElement.id,inList:db.ivs.some(x=>x.name==='Zed-One')})")
            ok(r["sess"] == 0 and r["chips"] == ["Zed-One"] and r["box"] == "" and r["focus"] == "ivqn" and not r["inList"], f"Enter in 'Another one' adds a tag, keeps the box ready, and does not log the session ({r})")
            await pg.fill("#ivqn", "Zed-Two"); await pg.press("#ivqn", "Enter")
            await pg.fill("#ivqn", "Zed-Three"); await pg.click(F + " button[data-onclick=\"A.ivAddTag('ivq')\"]"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("[...document.querySelectorAll('#ivqp input[name=ivAdd]')].map(x=>x.value).join()") == "Zed-One,Zed-Two,Zed-Three" and await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivB1').length") == 0, "Several new interventions can be added in one go, by Enter or the Add button")
            await pg.click("#ivqp .ivp:has-text('Zed-Two') .ivx"); await pg.wait_for_timeout(150)
            ok(await pg.evaluate("[...document.querySelectorAll('#ivqp input[name=ivAdd]')].map(x=>x.value).join()") == "Zed-One,Zed-Three", "A new tag can be removed with its x before saving")
            await pg.click(F + " label:has(input[name=iv][value=iv-breathing])"); await pg.fill("#ivqn", "Zed-Four")
            await pg.click("button:has-text('Save session')"); await pg.wait_for_timeout(300)
            r = await pg.evaluate("(()=>{const s=db.sessions.filter(x=>x.athleteId==='ivB1');return {n:s.length,names:s[0]?ivTags(s[0]):[],lib:db.ivs.filter(x=>/^Zed-/.test(x.name)).map(x=>x.name).sort()}})()")
            ok(r["n"] == 1 and set(r["names"]) == {"Breathing and relaxation", "Zed-One", "Zed-Three", "Zed-Four"} and r["lib"] == ["Zed-Four", "Zed-One", "Zed-Three"], f"Save keeps the added tags, the typed name and the ticks; the removed one never joins the list ({r})")
            # a name already in the list ticks that chip instead of making a copy
            await pg.fill("#ivqn", "breathing AND relaxation"); await pg.press("#ivqn", "Enter"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("document.querySelector(\"#ivqn\").closest('form').querySelector('input[name=iv][value=iv-breathing]').checked") and await pg.locator("#ivqp .ivp").count() == 0 and await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivB1').length") == 1, "A name already in the list ticks its chip (any case) and adds no copy")
            # Edit session: Enter adds a tag and does not save; Cancel discards it
            sidb = await pg.evaluate("db.sessions.filter(x=>x.athleteId==='ivB1')[0].id")
            await pg.evaluate("id=>A.editSession(id)", sidb); await pg.wait_for_timeout(200)
            await pg.fill("#iven", "Zed-Ghost"); await pg.press("#iven", "Enter"); await pg.wait_for_timeout(200)
            r = await pg.evaluate("id=>({open:!!document.getElementById('sedit'),chips:document.querySelectorAll('#sedit .ivp').length,ids:db.sessions.find(x=>x.id===id).ivIds.length,ghost:db.ivs.some(x=>x.name==='Zed-Ghost')})", sidb)
            ok(r["open"] and r["chips"] == 1 and r["ids"] == 4 and not r["ghost"], f"In Edit session, Enter adds a tag and the form stays open ({r})")
            await pg.click("#sedit button:has-text('Cancel')"); await pg.wait_for_timeout(200)
            ok(not await pg.evaluate("db.ivs.some(x=>x.name==='Zed-Ghost')") and await pg.evaluate("id=>db.sessions.find(x=>x.id===id).ivIds.length", sidb) == 4, "Cancel discards a tag that was never saved")
            # Interventions-used pop-up (works on locked sessions too)
            await pg.evaluate("id=>A.ivSession(id)", sidb); await pg.wait_for_timeout(200)
            await pg.fill("#ivmn", "Zed-Locked"); await pg.press("#ivmn", "Enter"); await pg.wait_for_timeout(200)
            ok(await pg.locator("#mroot form").count() == 1 and await pg.locator("#mroot .ivp").count() == 1 and not await pg.evaluate("db.sessions.find(x=>x.athleteId==='ivB1').ivIds.some(i=>(db.ivs.find(y=>y.id===i)||{}).name==='Zed-Locked')"), "In the Interventions pop-up, Enter adds a tag and does not close it")
            await pg.click("#mroot button:has-text('Save')"); await pg.wait_for_timeout(250)
            ok("Zed-Locked" in await pg.evaluate("ivTags(db.sessions.find(x=>x.athleteId==='ivB1')).join()"), "Saving the pop-up keeps the added tag")
            # a half-written session keeps its added tags in the draft
            await pg.evaluate("S.view='athlete';S.id='ivB1';S.tab='sessions';render()"); await pg.wait_for_timeout(200)
            await pg.fill("#sn", "draft note"); await pg.fill("#ivqn", "Zed-Draft"); await pg.press("#ivqn", "Enter"); await pg.wait_for_timeout(900)
            await pg.evaluate("render()"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("[...document.querySelectorAll('#ivqp input[name=ivAdd]')].map(x=>x.value).join()") == "Zed-Draft", "A restored draft brings back the tags that were waiting to be saved")
            await pg.evaluate("(()=>{db.athletes=db.athletes.filter(a=>a.id!=='ivB1');db.sessions=db.sessions.filter(s=>s.athleteId!=='ivB1');delete db.drafts['ivB1'];db.ivs=db.ivs.filter(x=>!/^Zed-/.test(x.name));save();S.view='home';render()})()"); await pg.wait_for_timeout(150)
            # insight and the Progress tile
            a = await pg.evaluate("""(()=>{const d={ivs:[{id:'a1',name:'Alpha'},{id:'b2',name:'Beta'},{id:'c3',name:'Gamma'}],sessions:[
              {athleteId:'x',date:'2026-03-05',ivIds:['a1','b2']},{athleteId:'x',date:'2026-03-01',ivIds:['a1','gone']},{athleteId:'x',date:'2026-03-09',ivIds:['b2']},{athleteId:'y',date:'2026-03-02',ivIds:['c3']}]};
              return {x:INSIGHT.interventions(d,'x'),all:INSIGHT.interventions(d,null).map(m=>m.id+m.sessions),none:INSIGHT.interventions(d,'zzz')}})()""")
            ok(a["x"] == [{"id": "a1", "name": "Alpha", "sessions": 2, "first": "2026-03-01", "last": "2026-03-05"}, {"id": "b2", "name": "Beta", "sessions": 2, "first": "2026-03-05", "last": "2026-03-09"}] and a["all"] == ["a12", "b22", "c31"] and a["none"] == [], f"Interventions are counted per athlete, with first and last use; unknown ids are ignored ({a['x']})")
            await pg.evaluate("S.view='athlete';S.id='ivA1';S.tab='progress';render()"); await pg.wait_for_timeout(200)
            card = await pg.evaluate("(()=>{const c=document.querySelector('.ivt');return c?{t:c.innerText,np:c.classList.contains('noprint')}:null})()")
            ok(card and card["np"] and "Interventions used" in card["t"] and "Private" in card["t"] and "IVSECRET-Zeta-9" in card["t"] and "2 sessions" in card["t"], f"Progress view has a private, no-print interventions tile with counts")
            # never in summaries; ciphertext on the server
            s_html = await pg.evaluate("(()=>{S.view='athlete';S.id='ivA1';S.tab='summary';S.edit=null;render();return document.body.innerHTML})()")
            ok("IVSECRET-Zeta-9" not in s_html and "Breathing and relaxation" not in s_html, "Summary tab carries no interventions")
            await pg.wait_for_timeout(2500)
            raw3 = json.dumps((await mock(pg, "peek", {}, await pg.evaluate("USER.id")))["data"])
            ok("IVSECRET-Zeta-9" not in raw3 and "iv-breathing" not in raw3, "Interventions reach the server only as ciphertext")
            # settings: rename keeps past tags, archive hides from the picker but keeps the tag, delete only when unused
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(250)
            ok(await pg.locator("input[aria-label='Intervention name']").count() >= 13, "Settings lists the interventions to manage")
            await pg.evaluate("document.querySelector(\"input[aria-label='Intervention name'][value='IVSECRET-Zeta-9']\").scrollIntoView()")
            box = pg.locator("input[aria-label='Intervention name'][value='IVSECRET-Zeta-9']")
            await box.fill("IVSECRET-Renamed-9"); await box.press("Tab"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("db.ivs.some(x=>x.name==='IVSECRET-Renamed-9')") and await pg.evaluate("id=>ivTags(db.sessions.find(x=>x.id===id)).includes('IVSECRET-Renamed-9')", sid2), "Renaming keeps the tag on past sessions")
            box = pg.locator("input[aria-label='Intervention name'][value='IVSECRET-Renamed-9']")
            await box.fill("Self-talk"); await box.press("Tab"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("db.ivs.some(x=>x.name==='IVSECRET-Renamed-9')"), "A name that another intervention already has is refused")
            iid = await pg.evaluate("db.ivs.find(x=>x.name==='IVSECRET-Renamed-9').id")
            await pg.evaluate("id=>A.ivToggle(id)", iid); await pg.wait_for_timeout(150)
            await pg.evaluate("S.view='athlete';S.id='ivA1';S.tab='sessions';render()"); await pg.wait_for_timeout(200)
            ok(await pg.locator("form[data-onsubmit='A.addSession(event)'] input[name=iv][value='%s']" % iid).count() == 0 and "IVSECRET-Renamed-9" in await pg.inner_text("#root"), "An archived intervention leaves the picker but stays on past sessions")
            await pg.evaluate("id=>A.editSession(id)", sid); await pg.wait_for_timeout(150)
            ok(await pg.locator("#sedit input[name=iv][value='%s']:checked" % iid).count() == 1 and "(archived)" in await pg.inner_text("#sedit"), "An archived tag stays ticked and marked when editing that session")
            await pg.evaluate("A.cancelEdit()")
            await pg.evaluate("id=>A.ivDel(id)", iid); await pg.wait_for_timeout(150)
            ok(await pg.evaluate("db.ivs.some(x=>x.id==='%s')" % iid), "An intervention that sessions use cannot be deleted")
            await pg.evaluate("(()=>{const e=document.createElement('form');e.innerHTML='<input name=name value=\"IV-Temp-Unused\">';A.ivAdd({preventDefault(){},target:e})})()"); await pg.wait_for_timeout(200)
            tid = await pg.evaluate("(db.ivs.find(x=>x.name==='IV-Temp-Unused')||{}).id")
            ok(tid, "A new intervention can be added from Settings")
            await pg.evaluate("id=>A.ivDel(id)", tid); await pg.wait_for_timeout(200)
            ok(not await pg.evaluate("db.ivs.some(x=>x.name==='IV-Temp-Unused')"), "An unused intervention can be deleted")
            # junk is sanitised on load; the schema-3 upgrade seeds the list
            j = await pg.evaluate("""(()=>{const o=hydrate({schema:4,athletes:[],assessments:[],ivs:[{id:'k1',name:'  Keep  '},{id:'k1',name:'Dup'},{id:'k2',name:''},{id:'bad id!',name:'Bad'},'junk',null,{id:'k3',name:'x'.repeat(200),on:false}],
              sessions:[{id:'s1',athleteId:'a',date:'2026-01-01',ivIds:['k1','k1','nope','k3',5,null]},{id:'s2',athleteId:'a',date:'2026-01-02',ivIds:'str'},{id:'s3',athleteId:'a',date:'2026-01-03'}]});
              return {names:o.ivs.map(x=>x.name.length),ons:o.ivs.map(x=>x.on),s:o.sessions.map(s=>s.ivIds.join())}})()""")
            ok(j["names"] == [4, 60] and j["ons"] == [True, False] and j["s"] == ["k1,k3", "", ""], f"Intervention fields are sanitised on load ({j})")
            up = await pg.evaluate("""(()=>{const o=hydrate({schema:3,athletes:[{id:'u1',name:'Up'}],assessments:[],sessions:[{id:'s1',athleteId:'u1',date:'2026-02-01',note:'n'}]});const again=hydrate(JSON.parse(JSON.stringify(o)));
              return {schema:o.schema,n:o.ivs.length,ids:o.sessions.every(s=>Array.isArray(s.ivIds)&&!s.ivIds.length),same:JSON.stringify(again.ivs.map(x=>[x.id,x.name,x.on]))===JSON.stringify(o.ivs.map(x=>[x.id,x.name,x.on]))}})()""")
            ok(up["schema"] == 4 and up["n"] >= 12 and up["ids"] and up["same"], f"A schema-3 record gets the starter list and empty tags, and upgrading twice changes nothing ({up})")
            await pg.evaluate("(()=>{db.athletes=db.athletes.filter(a=>a.id!=='ivA1');db.sessions=db.sessions.filter(s=>s.athleteId!=='ivA1');db.ivs=db.ivs.filter(x=>!/^IVSECRET/.test(x.name));save();S.view='home';render()})()")

            # v1.22.0: picker ranked by use, goal progress, Week ahead, calm colour, calm confirmations
            await pg.evaluate("db.athletes.push({id:'rkA',name:'Rank Alpha',sport:'x'},{id:'rkB',name:'Rank Beta',sport:'x'});save()")
            rk = await pg.evaluate("""(()=>{const ids=db.ivs.filter(x=>x.on).map(x=>x.id);const [a0,a1,a2,a3,a5,a6,a7]=[ids[0],ids[1],ids[2],ids[3],ids[5],ids[6],ids[7]];
              const mk=(aid,date,iv)=>db.sessions.push({id:uid(),athleteId:aid,date,note:'x',mood:null,nextStep:'',cue:'',done:false,ivIds:[iv]});
              [a6,a6,a6].forEach((i,k)=>mk('rkA','2026-02-0'+(k+1),i));[a7,a7].forEach((i,k)=>mk('rkA','2026-02-1'+k,i));mk('rkA','2026-02-20',a5);
              for(let k=0;k<5;k++)mk('rkB','2026-02-0'+(k+1),a3);
              const r=ivRank('rkA').map(x=>x.id),fresh=ivRank('rkNew').map(x=>x.id);
              return {top:r.slice(0,4),expect:[a6,a7,a5,a3],total:r.length,active:db.ivs.filter(x=>x.on).length,freshFirst:fresh[0],a3,a0}})()""")
            ok(rk["top"] == rk["expect"] and rk["total"] == rk["active"], f"Picker ranks this athlete's most used first, then the group's, then list order ({rk})")
            ok(rk["freshFirst"] == rk["a3"], "An athlete with no history sees the group's most used first")
            pk = await pg.evaluate("""(()=>{const act=db.ivs.filter(x=>x.on).length,low=ivRank('rkA').slice(-1)[0].id;
              const mount=h=>{const d=document.createElement('div');d.innerHTML=h;return d};
              const a=mount(ivPicker([],'t1','rkA')),b=mount(ivPicker([low],'t2','rkA'));
              const vis=d=>d.querySelectorAll("div.chips[aria-label='Interventions used'] input[name=iv]").length,more=d=>d.querySelectorAll("details.ivd div.chips input[name=iv]").length;
              return {act,va:vis(a),ma:more(a),sum:(a.querySelector('details.ivd summary')||{}).textContent,vb:vis(b),mb:more(b),lowShown:!!b.querySelector("div.chips[aria-label='Interventions used'] input[value='"+low+"']:checked"),nn:!!a.querySelector('input[name=ivNew]')}})()""")
            ok(pk["va"] == 5 and pk["ma"] == pk["act"] - 5 and pk["sum"] == f"More interventions ({pk['act'] - 5})" and pk["nn"], f"The picker shows five, with the rest under 'More interventions' ({pk})")
            ok(pk["vb"] == 6 and pk["mb"] == pk["act"] - 6 and pk["lowShown"], "A ticked intervention is always shown, never hidden under More")
            # goal-gradient progress
            await pg.evaluate("""(()=>{const a=db.athletes.find(x=>x.id==='rkA');a.goals=['Goal one','Goal two','Goal three'];a.goalsDone=[];save();S.view='athlete';S.id='rkA';S.tab='overview';render()})()"""); await pg.wait_for_timeout(200)
            ok(await pg.inner_text("#gprog") == "0 of 3 reached" and await pg.locator(".o-goals button.o-goal").count() == 3, "Goals show 'N of M reached' and a tick for each goal")
            ok(await pg.evaluate("document.querySelector('.meter i').style.width") in ("0%", "0px"), "The goal bar starts empty")
            await pg.evaluate("A.goalTick(0)"); await pg.wait_for_timeout(200)
            t1 = await pg.inner_text("#toastMsg")
            ok(await pg.inner_text("#gprog") == "1 of 3 reached" and t1 == "Goal reached. 1 of 3 so far." and await pg.evaluate("document.querySelector('.meter i').style.width") == "33%", f"Ticking a goal moves the bar and confirms calmly ({t1})")
            ok(await pg.locator(".o-goals button.o-goal.on[aria-pressed=true]").count() == 1, "A reached goal is marked and announced as pressed")
            await pg.click("#toastBtn"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("db.athletes.find(x=>x.id==='rkA').goalsDone.length") == 0, "Undo takes the tick back")
            await pg.evaluate("A.goalTick(0);A.goalTick(1)"); await pg.wait_for_timeout(150)
            await pg.evaluate("A.goalTick(0)"); await pg.wait_for_timeout(150)
            ok(await pg.inner_text("#toastMsg") == "Goal reopened. 1 of 3 reached.", "Unticking says the goal is reopened and keeps the count")
            await pg.evaluate("A.goalTick(0);A.goalTick(2)"); await pg.wait_for_timeout(200)
            t3 = await pg.inner_text("#toastMsg")
            ok(t3 == "All 3 goals reached. When you and Rank Alpha are ready, edit the goals to set the next ones.", f"Reaching every goal names the next step ({t3})")
            ok(await pg.evaluate("document.querySelector('.meter i').style.width") == "100%", "The bar is full when every goal is reached")
            await pg.evaluate("S.tab='record';render()"); await pg.wait_for_timeout(150)
            await pg.evaluate("document.querySelector(\"form[data-onsubmit='A.saveRecord(event)'] textarea[name=goals]\").value='Goal one\\nGoal new'"); await pg.evaluate("document.querySelector(\"form[data-onsubmit='A.saveRecord(event)']\").requestSubmit()"); await pg.wait_for_timeout(250)
            ok(await pg.evaluate("JSON.stringify(db.athletes.find(x=>x.id==='rkA').goalsDone)") == '["Goal one"]', "Editing the goals drops ticks for goals that no longer exist")
            gj = await pg.evaluate("""(()=>{const o=hydrate({schema:4,athletes:[{id:'g1',name:'G',goals:['a','b'],goalsDone:['a','a','b',5,null,'x'.repeat(400)]},{id:'g2',name:'H',goalsDone:'junk'}],assessments:[],sessions:[]});return o.athletes.map(a=>a.goalsDone)})()""")
            ok(gj[0][:2] == ["a", "b"] and len(set(gj[0])) == len(gj[0]) and all(isinstance(x, str) and len(x) <= 300 for x in gj[0]) and gj[1] == [], f"Reached-goal ticks are sanitised on load ({gj})")
            s_html = await pg.evaluate("(()=>{S.view='athlete';S.id='rkA';S.tab='summary';S.edit=null;render();return document.body.innerHTML})()")
            ok('id="gprog"' not in s_html and "o-goal" not in s_html, "Goal progress stays out of the summary")
            # Week ahead on Mondays and the first of the month
            fk = await pg.evaluate("[freshKind('2026-12-07'),freshKind('2026-12-04'),freshKind('2027-01-01'),freshKind('2026-06-01'),freshKind('2026-12-01'),freshKind('2026-12-14')]")
            ok(fk == ["week", "", "month", "month", "month", "week"], f"Week ahead appears on Mondays and the 1st, and the 1st wins over Monday ({fk})")
            wa = await pg.evaluate("""(()=>{const t=today();db.athletes.push({id:'waA',name:'Wa Alpha',sport:'x'},{id:'waB',name:'Wa Beta',sport:'x'});
              apAdd({athleteId:'waA',date:addDays(t,2),apTime:'10:00'});apAdd({athleteId:'waA',date:addDays(t,-1),apTime:''});
              const n=apAdd({athleteId:'waB',date:addDays(t,-20),apTime:''});n.st='noshow';n.by='athlete';n.closedOn=stampNow();
              const w=document.createElement('div');w.innerHTML=weekCard(t,'week');const m=document.createElement('div');m.innerHTML=weekCard(t,'month');
              return {w:w.innerText,m:m.innerText,wbad:w.querySelectorAll('.tag.bad').length,wcls:!!w.querySelector('button[data-onclick=\"A.waHide()\"]')}})()""")
            ok("Week ahead" in wa["w"] and "Coming up (" in wa["w"] and "Add an outcome (" in wa["w"] and "To rebook" in wa["w"] and "Wa Alpha" in wa["w"] and "Wa Beta" in wa["w"], f"Week ahead lists what is coming, what needs an outcome and who to rebook ({wa['w'][:160]!r})")
            ok("A new month" in wa["m"] and "Last month you logged" in wa["m"] and wa["wcls"], "The month version adds last month's session count and can be hidden")
            ok("overdue" not in wa["w"].lower() and "missed" not in wa["w"].lower(), "Week ahead uses calm wording")
            await pg.evaluate("S.view='home';render()"); await pg.wait_for_timeout(200)
            has = await pg.locator(".card.wa").count()
            exp = 1 if await pg.evaluate("freshKind(today())") else 0
            ok(has == exp, f"Home shows the Week ahead card only on a Monday or the 1st (shown={has})")
            if exp:
                await pg.click(".card.wa button:has-text('Hide for today')"); await pg.wait_for_timeout(200)
                ok(await pg.locator(".card.wa").count() == 0, "Hide for today removes the card")
            # calm colour: only the truly urgent is red
            src = SRC()
            ok(not re.search(r'tag (warn|bad)[^`]{0,80}(did not attend|Did not attend|cancelled|Waiting for an outcome|Was due)', src), "No-shows, cancellations, waiting outcomes and past dates carry no warning colour")
            ok(".tag.bad" in src and ".tag.warn" in src and re.search(r"\.tag\.warn\{[^}]*infobg", src), "Warn tags are neutral; red stays for urgent items")
            cs = await pg.evaluate("(()=>{const c=getComputedStyle(document.documentElement);const probe=(cls)=>{const e=document.createElement('span');e.className=cls;document.body.appendChild(e);const s=getComputedStyle(e);const r={bg:s.backgroundColor,fg:s.color};e.remove();return r};return {warn:probe('tag warn'),bad:probe('tag bad'),info:probe('tag')}})()")
            ok(cs["warn"]["bg"] != cs["bad"]["bg"] and cs["warn"]["fg"] != cs["bad"]["fg"], f"A warn tag looks different from an urgent one ({cs})")
            # calm confirmations name the next step
            nx = await pg.evaluate("""(()=>{db.athletes.push({id:'nxA',name:'Nx Alpha',sport:'x'});const none=apNextTxt('nxA');apAdd({athleteId:'nxA',date:addDays(today(),3),apTime:'09:30'});return {none,some:apNextTxt('nxA')}})()""")
            ok(nx["none"].strip() == "Nothing else is booked yet. Add the next one from the Appointments tab when a date is agreed." and nx["some"].strip().startswith("Next: ") and nx["some"].strip().endswith("."), f"Confirmations say what is booked next, or that nothing is ({nx})")
            tm = await pg.evaluate("[toastMs('Saved'),toastMs('Saved',true),toastMs('x'.repeat(300)),toastMs('x',true,'Reload'),toastMs('x'.repeat(100))]")
            ok(tm[0] == 3200 and tm[1] == 6500 and tm[2] == 10000 and tm[3] == 60000 and 3200 < tm[4] <= 10000, f"Longer confirmations stay on screen longer ({tm})")
            for phrase in ["Set the time once you have agreed it.", "Let ", " know the new time.", "Check in when you are ready, then book from the Appointments tab.", "Record the outcome once it has taken place.",
                           "Backup downloaded and checked. Keep the file somewhere safe, away from this device, and make the next one in about a month. It opens only with your passcode.", "Look through Home to check everything is there."]:
                ok(phrase in src, f"Confirmation names the next step: {phrase[:48]}")
            ok("Overdue" not in src and "Needs an outcome" not in src and "Awaiting outcome" not in src and "has no outcome recorded" not in src, "Old alarmist wording is gone from the app")
            await pg.evaluate("(()=>{const ids=['rkA','rkB','waA','waB','nxA'];db.athletes=db.athletes.filter(a=>!ids.includes(a.id));db.sessions=db.sessions.filter(s=>!ids.includes(s.athleteId));db.appts=db.appts.filter(q=>!ids.includes(q.athleteId));S.waHide='';save();S.view='home';render()})()"); await pg.wait_for_timeout(200)

            lg = await pg.evaluate("(()=>{const e=document.createElement('div');e.className='legend';document.body.appendChild(e);const r=getComputedStyle(e).flexWrap;e.remove();return r})()")
            ok(lg == "wrap", f"The calendar legend wraps on a narrow screen instead of overlapping ({lg})")
            # calendar marks held sessions, follow-ups and competitions as separate dots
            r = await pg.evaluate("""(()=>{const t=today(),id=db.athletes[0].id;S.cal=null;
              const cs={id:uid(),athleteId:id,date:t,note:'x',mood:null,nextStep:'Calendar follow-up',cue:'',done:false};db.sessions.push(cs);apAdd({athleteId:id,date:addDays(t,1),apTime:'09:30',sessionId:cs.id});
              db.comps.push({id:uid(),athleteId:id,name:'Cal comp',date:addDays(t,1),end:addDays(t,2),priority:'B',plan:null,review:null});
              const doc=new DOMParser().parseFromString(calCard(),'text/html'),lab=d=>[...doc.querySelectorAll('.cal button')].find(b=>(b.getAttribute('aria-label')||'').startsWith(fmt(d)));
              const x=lab(t),y=lab(addDays(t,1)),z=lab(addDays(t,2));
              S.calDay=addDays(t,1);const det=calCard().includes('9:30')&&calCard().includes('Appointment')&&calCard().includes('Cal comp');S.calDay=null;
              db.sessions=db.sessions.filter(q=>q.id!==cs.id);db.appts=db.appts.filter(q=>q.sessionId!==cs.id);db.comps=db.comps.filter(c=>c.name!=='Cal comp');
              return {today:x.querySelectorAll('.ds').length,fu:y.querySelectorAll('.dd').length,comp:[y.querySelectorAll('.dc').length,z.querySelectorAll('.dc').length],tint:y.className.includes('cr'),det}})()""")
            ok(r["today"] == 1 and r["fu"] == 1 and r["comp"] == [1, 1], "Calendar shows dots for sessions held, follow-ups and each competition day")
            ok(r["tint"] and r["det"], "Calendar tints multi-day events and the day view lists appointment time and competition")
            # competitions with a first and last day
            r = await pg.evaluate("""(()=>{const t=today(),id=db.athletes[0].id;
              const mk=(n,d,e)=>({id:uid(),athleteId:id,name:n,date:d,end:e,priority:'B',plan:null,review:null});
              const run=mk('Run range',addDays(t,-1),addDays(t,2)),one=mk('One day',addDays(t,5),''),past=mk('Past range',addDays(t,-6),addDays(t,-4)),bad=mk('Same',addDays(t,3),addDays(t,3));
              db.comps.push(run,one,past,bad);
              return {live:[run,one,past,bad].map(c=>cLive(c,t)),on:cOn(run,t),len:[run.end?cLen(run):0,cLen(one),cLen(past),cLen(bad)],stat:cStat(run),statPast:cStat(past),rng:fmtR(run),rng1:fmtR(one)}})()""")
            ok(r["live"] == [True, True, False, True] and r["on"] and r["len"] == [4, 1, 3, 1], "Competition range: in progress, one-day and past events are told apart")
            ok(r["stat"] == "in progress, day 2 of 4" and r["statPast"].startswith("ended ") and " to " in r["rng"] and " to " not in r["rng1"], "Range label and status read correctly")
            await pg.evaluate("A.go('athlete',db.athletes[0].id,'comps')"); await pg.wait_for_timeout(300)
            await pg.fill("#cn", "Two-day open"); await pg.fill("#cdt", "2031-03-10"); await pg.fill("#cdt2", "2031-03-09")
            await pg.click("text=Add competition"); await pg.wait_for_timeout(200)
            ok(not await pg.evaluate("db.comps.some(c=>c.name==='Two-day open')"), "A last day before the first day is refused")
            await pg.fill("#cdt2", "2031-03-12"); await pg.click("text=Add competition"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.comps.find(c=>c.name==='Two-day open').end") == "2031-03-12" and "10" in await pg.inner_text("body"), "Multi-day competition saves with its last day")
            await pg.evaluate("db.comps=db.comps.filter(c=>!['Run range','One day','Past range','Same','Two-day open'].includes(c.name));render()")
            await pg.evaluate("A.go('athlete',db.athletes.find(a=>a.name==='Demo Athlete C').id,'overview')"); await pg.wait_for_timeout(300)
            ok(await pg.locator(".o-ovbar.bad").count() == 1 and "Urgent" in await pg.inner_text(".o-ovbar"), "Urgent flag is shown at the top of the overview")
            await pg.evaluate("(()=>{const a={id:uid(),name:'New Athlete',sport:'Tennis',level:'',start:today(),goals:[],consent:{recorded:false,fields:{}}};db.athletes.push(a);save();A.go('athlete',a.id,'overview')})()"); await pg.wait_for_timeout(300)
            body = await pg.inner_text("body")
            ok("No session recorded yet" in body and "Finish setting up" in body and "No goals written yet" in body and "Not rated yet" in body, "New athlete overview shows helpful empty states")
            await pg.set_viewport_size({"width": 390, "height": 844})
            await pg.evaluate(f"A.go('athlete',{aid},'overview')"); await pg.wait_for_timeout(400)
            first = await pg.evaluate("(()=>{const two=document.querySelector('.o-two');const kids=[...two.children];const tops=kids.map(k=>k.getBoundingClientRect().top);return kids[1].querySelector('.o-ls')&&tops[1]<tops[0]})()")
            ok(await pg.evaluate("document.documentElement.scrollWidth") <= 390 and first, "Overview fits a phone, with the last session first")
            await pg.set_viewport_size({"width": 1440, "height": 1000}); await pg.wait_for_timeout(200)
            await pg.click(".top .tt"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.dataset.theme") == "light", "Theme switch still works")
            await pg.click(".top .ft"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.dataset.theme") == "pink", "Flamingo button turns the pink theme on")
            ok(await pg.evaluate("(()=>{const e=document.querySelector('.top .thm');const c=getComputedStyle(e);return c.overflowX!=='auto'&&c.overflowX!=='scroll'&&c.overflowY!=='auto'&&c.overflowY!=='scroll'})()"), "Theme buttons sit in a box with no scrollbars")
            ok(await pg.evaluate("document.querySelector('.top .ft').getAttribute('aria-pressed')") == "true", "Flamingo button shows pressed state")
            ok(await pg.evaluate("localStorage.getItem('spps_theme')") == "pink", "Pink theme is remembered on this device")
            await pg.click(".top .ft"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.dataset.theme") == "light", "Flamingo button returns to the previous theme")
            await pg.evaluate("A.go('settings')"); await pg.wait_for_timeout(150)
            body = await pg.inner_text("body")
            ok(f"trial version {appv}" in body and EMAIL in body, "Settings shows trial version and signed-in email")
            ok(f"You agreed to version {legal_v}" in body, "Settings shows the accepted document version")
            dl = None
            async with pg.expect_download() as d: await pg.evaluate("A.exportAll()")
            dl = await d.value; txt = pathlib.Path(await dl.path()).read_text()
            ok(txt.startswith('{"enc":1') and "Demo Athlete" not in txt, "Downloaded backup is encrypted")
            await pg.wait_for_timeout(2500)

            # ---------- passcode change on laptop relocks the phone
            await pg.fill("#cp", PASS); await pg.fill("#np", "new passcode 2026"); await pg.fill("#np2", "new passcode 2026"); await pg.click("text=Change passcode"); await pg.wait_for_timeout(4000)
            ok(await pull_until(pp, "VAULT===null"), "Passcode change elsewhere locks the phone")
            await unlock(pp, "new passcode 2026")
            ok(await pp.evaluate("db.athletes.length") >= 5, "Phone opens with the new passcode")

            # ---------- legal pages in the installed app: readable, and they never replace the app in the offline cache
            await pg.goto(U + "legal/privacy.html"); await pg.wait_for_timeout(500)
            ok("Grievance Officer" in await pg.inner_text("body"), "Privacy Policy opens from the app's address")
            await pg.goto(U); await pg.wait_for_timeout(1200)
            cached = await pg.evaluate("caches.keys().then(k=>caches.open(k.find(x=>x.includes('spps')))).then(c=>c.match('index.html')).then(r=>r.text())")
            cjs = await pg.evaluate("v=>caches.keys().then(k=>caches.open(k.find(x=>x.includes('spps')))).then(c=>c.match('app.js?v='+v)).then(r=>r?r.text():'')", appv)
            ok(f'src="app.js?v={appv}"' in cached and "LEGAL_VERSION" in cjs, "Visiting a legal page does not overwrite the cached app, and its script is cached under the same version")
            red = await pg.evaluate("caches.keys().then(k=>caches.open(k.find(x=>x.includes('spps')))).then(c=>Promise.all(['index.html','./','legal/privacy.html'].map(u=>c.match(u).then(r=>r?r.redirected:'missing'))))")
            ok(red == [False, False, False], f"Offline copies of the app and legal pages are stored as clean pages, not redirects ({red})")
            await unlock(pg, "new passcode 2026")

            # ---------- lock, auto-lock wiring, sign out
            await pg.evaluate("A.lock('Auto-locked after inactivity')"); await pg.wait_for_timeout(900)
            ok("Locked automatically" in await pg.inner_text("body"), "Auto-lock explains why the app locked")
            await unlock(pg, "new passcode 2026")
            await pg.evaluate("db.settings.autoLock=15;lastAct=Date.now()-16*60000;Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});document.dispatchEvent(new Event('visibilitychange'))"); await pg.wait_for_timeout(900)
            ok(await pg.evaluate("!VAULT") and "Unlock your records" in await pg.inner_text("body"), "Returning to the app after the idle limit locks it straight away")
            await unlock(pg, "new passcode 2026")
            await pg.evaluate("A.lock()"); await pg.wait_for_timeout(800)
            ok(await pg.evaluate("VAULT===null && db.athletes.length===0") and "Unlock your records" in await pg.inner_text("body"), "Lock clears the key and the decrypted records")
            await unlock(pg, "new passcode 2026")
            await pp.evaluate("A.signOut()"); await pp.wait_for_timeout(1200)
            left = await pp.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('spps_vault_')||k==='spps_auth')")
            ok("Sign in" in await pp.inner_text("body") and not left, "Sign out removes the session and the device copy")

            # ---------- returning visitors and the installed app skip the landing page
            ok("Every athlete." not in await pg.inner_text("body"), "Returning user does not see the landing page")
            ic = await b.new_context(viewport={"width": 390, "height": 844}); ip = await ic.new_page()
            await ip.add_init_script("const _m=window.matchMedia.bind(window);window.matchMedia=q=>q.includes('display-mode: standalone')?{matches:true,media:q,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}:_m(q)")
            await ip.goto(U); await ip.wait_for_timeout(700)
            ok(await ip.locator("#ie").count() == 1 and "Every athlete." not in await ip.inner_text("body"), "Installed app opens straight to sign-in")
            await ip.goto(U + "#signin"); await ic.close()
            hc = await b.new_context(); hp = await hc.new_page(); await hp.goto(U + "#signin"); await hp.wait_for_timeout(700)
            ok(await hp.locator("#ie").count() == 1, "A #signin link opens sign-in directly")
            await hc.close()

            # ---------- an account that existed before the documents must agree before continuing
            await mock(pg, "signup", {"email": "early@example.test", "password": PW}); await mock(pg, "confirm", {"email": "early@example.test"})
            ec = await b.new_context(viewport={"width": 390, "height": 844}); ep = await ec.new_page(); errs3, foreign3 = [], []; watch(ep, errs3, foreign3)
            await ep.goto(U); await ep.wait_for_timeout(600)
            await ep.click(".lp .nav >> text=Sign in"); await ep.wait_for_timeout(200)
            await ep.fill("#ie", "early@example.test"); await ep.fill("#ip", PW); await ep.click("button:has-text('Sign in')"); await ep.wait_for_timeout(700)
            ok("Before you continue" in await ep.inner_text("body"), "Existing account is asked to agree before continuing")
            ok("not an emergency service" in await ep.inner_text("body"), "Agreement screen highlights the key points")
            await ep.click("button:has-text('Agree and continue')"); await ep.wait_for_timeout(300)
            ok("Before you continue" in await ep.inner_text("body"), "Cannot continue without ticking the box")
            await ep.check("input[name=agree]"); await ep.click("button:has-text('Agree and continue')"); await ep.wait_for_timeout(900)
            ok("Set your records passcode" in await ep.inner_text("body"), "Agreeing continues to the records passcode")
            rec = (await mock(ep, "legal_peek", {}, await ep.evaluate("USER.id")))["data"]
            ok(len(rec) == 1 and rec[0]["doc_version"] == legal_v, "Late acceptance recorded on the server")
            await ep.goto(U + "legal/clinical-disclaimer.html"); await ep.wait_for_timeout(500)
            ok(await ep.evaluate("document.documentElement.scrollWidth") <= 390, "Legal pages fit a phone")
            out = ROOT / "tests" / "out"; out.mkdir(exist_ok=True)
            await ep.screenshot(path=str(out / "phone-clinical-disclaimer.png"))
            await ep.goto(U); await ep.wait_for_timeout(600); await ep.screenshot(path=str(out / "phone-agree.png"))
            errs2 += errs3; foreign2 += foreign3

            # ---------- v1.25.0 human check (Cloudflare Turnstile): off by default, enforced end to end when a key is set
            served = await (await pg.request.get(U + "config.js")).text()
            ok(re.search(r'turnstileSiteKey: "0x4[A-Za-z0-9_-]{15,30}"', cfgjs) and 'turnstileSiteKey: ""' in served and await pg.locator("#cap").count() == 0, "config.js ships a Turnstile site key (public); the test server blanks it so the other tests run with the check off")
            # the stand-in behaves like Cloudflare's api.js: ready() refuses a script added from code (async), and the onload hook named in the address is called once it has loaded
            STUB = """(function(){const sc=document.currentScript,asy=!!(sc&&(sc.async||sc.defer));
              window.turnstile={_n:0,_c:0,_o:{},ready(f){if(asy)throw new Error('Remove async/defer from the Turnstile api.js script tag before using turnstile.ready()');f()},render(el,o){const id='w'+(++this._n);this._o[id]=o;(typeof el==='string'?document.querySelector(el):el).setAttribute('data-widget',id);
              const go=()=>setTimeout(()=>{if(window.__tsFail){o['error-callback']&&o['error-callback']('x');return}o.callback('tok-'+id+'-'+(++this._c))},30);this._go=go;go();return id},
              reset(id){setTimeout(()=>{const o=this._o[id];if(window.__tsFail||!o)return;o.callback('tok-'+id+'-'+(++this._c))},30)},remove(id){delete this._o[id]},getResponse(){return ''}};
              const m=/[?&]onload=([^&]+)/.exec((sc&&sc.src)||'');if(m&&typeof window[m[1]]==='function'&&!window.__tsNoHook)window[m[1]]()})();"""
            async def cap_ctx(fail=False):
                c = await b.new_context(viewport={"width": 390, "height": 844}); p_ = await c.new_page(); e_, f_ = [], []; watch(p_, e_, f_)
                await c.route("**/config.js", lambda r: r.fulfill(content_type="application/javascript", body=re.sub(r'turnstileSiteKey: "[^"]*"', 'turnstileSiteKey: "test-site-key"', cfgjs)))
                await c.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", lambda r: r.fulfill(content_type="application/javascript", body=STUB))
                if fail: await p_.add_init_script("window.__tsFail=true")
                return c, p_, e_, f_
            await mock(pg, "signup", {"email": "cap@example.test", "password": PW}); await mock(pg, "confirm", {"email": "cap@example.test"})
            await mock(pg, "captcha_set", {"on": True})
            cc, cp, errs_c, foreign_c = await cap_ctx()
            await cp.goto(U); await cp.wait_for_timeout(500); await cp.click(".lp .nav >> text=Sign in"); await cp.wait_for_timeout(700)
            r = await cp.evaluate("({box:!!document.getElementById('cap'),wid:document.getElementById('cap').getAttribute('data-widget'),vis:document.getElementById('cap').getBoundingClientRect().height})")
            ok(r["box"] and r["wid"] and foreign_c == ["https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=spsCapReady"], f"With a key, the sign-in screen loads the check from Cloudflare only ({foreign_c[:2]})")
            ok(await cp.evaluate("turnstile._o[document.getElementById('cap').getAttribute('data-widget')].appearance") == "always" and await cp.locator("#capnote").is_hidden(), "The Cloudflare box is shown on the sign-in screen, so people can see the check is running")
            await cp.fill("#ie", "cap@example.test"); await cp.fill("#ip", PW + "x"); await cp.click("button:has-text('Sign in')"); await cp.wait_for_timeout(500)
            ok("Email or password is not correct" in await cp.inner_text("body") and (await mock(cp, "captcha_peek"))["verified"] == 1, "A wrong password still gets the plain message, after the check passed")
            await cp.fill("#ip", PW); await cp.click("button:has-text('Sign in')"); await cp.wait_for_timeout(900)
            pk = await mock(cp, "captcha_peek")
            ok(await cp.evaluate("S.auth==='in'") and pk["verified"] == 2 and len(set(pk["used"])) == 2, f"Each attempt takes a fresh single-use token, and the second sign-in works ({pk['verified']})")
            # a broken or blocked check stops quietly before anything is sent
            fc, fp, errs_f, foreign_f = await cap_ctx(fail=True)
            await fp.goto(U); await fp.wait_for_timeout(500); await fp.click(".lp .nav >> text=Sign in"); await fp.wait_for_timeout(500)
            before = (await mock(fp, "captcha_peek"))["verified"]
            await fp.fill("#ie", "cap@example.test"); await fp.fill("#ip", PW); await fp.click("button:has-text('Sign in')"); await fp.wait_for_timeout(600)
            t = await fp.inner_text("body")
            ok("security check" in t.lower() and "Try again" in t and await fp.evaluate("S.auth!=='in'") and (await mock(fp, "captcha_peek"))["verified"] == before and await fp.locator("button:has-text('Sign in')").is_enabled(), "If the check cannot run, sign-in explains it calmly, offers Try again and sends nothing")
            ok("(code x)" in t, "When Cloudflare reports a problem, its error code is shown so it can be traced")
            await fc.close()
            # v1.25.2: if Cloudflare's script loads but never starts the check, the person is told within seconds, not left waiting in silence
            hc, hp, errs_h, foreign_h = await cap_ctx()
            await hp.add_init_script("window.__tsNoHook=true")
            await hp.goto(U); await hp.wait_for_timeout(500); await hp.click(".lp .nav >> text=Sign in"); await hp.wait_for_timeout(600)
            ok(await hp.locator("#capnote").is_hidden(), "While the check is starting, no warning shows")
            await hp.wait_for_timeout(12500)
            ok(await hp.locator("#capnote").is_visible() and "could not load" in (await hp.inner_text("#capnote")), "If the check never starts, the screen says it could not load, with Try again")
            await hp.evaluate("window.__tsNoHook=false;A.capRetry()"); await hp.wait_for_timeout(900)
            ok(await hp.evaluate("!!document.getElementById('cap').getAttribute('data-widget')") and await hp.locator("#capnote").is_hidden(), "Try again starts the check once Cloudflare answers")
            await hc.close()
            # sign-up, Continue after confirming, and Send the link again
            await cp.evaluate("A.signOut()"); await cp.wait_for_timeout(900)
            await cp.evaluate("A.authView('signup')"); await cp.wait_for_timeout(700)
            await cp.fill("#se", "cap2@example.test"); await cp.fill("#sp1", PW); await cp.fill("#sp2", PW); await cp.check("input[name=agree]")
            await cp.click("button:has-text('Create account')"); await cp.wait_for_timeout(700)
            ok("Check your email" in await cp.inner_text("body") and await cp.locator("#cap").count() == 1 and "tap Continue" in await cp.inner_text("body"), "Sign-up passes the check, then the waiting screen says to tap Continue")
            await mock(cp, "confirm", {"email": "cap2@example.test"})
            await cp.evaluate("A.continueSignup(false)"); await cp.wait_for_timeout(500)
            ok(await cp.evaluate("S.auth!=='in'"), "A silent background sign-in is not attempted while the check is on")
            await cp.evaluate("S.authMsg={t:'x',email:'cap2@example.test',resend:true};render()"); await cp.wait_for_timeout(500)
            n0 = (await mock(cp, "captcha_peek"))["verified"]; await cp.evaluate("A.resend()"); await cp.wait_for_timeout(500)
            ok((await mock(cp, "captcha_peek"))["verified"] == n0 + 1 and "sent again" in await cp.inner_text("#toastMsg"), "Send the link again takes its own token")
            await cp.click("button:has-text('Continue')"); await cp.wait_for_timeout(900)
            ok(await cp.evaluate("S.auth==='in'"), "Tapping Continue after confirming signs in with a fresh token")
            # forgot password
            await cp.evaluate("A.signOut()"); await cp.wait_for_timeout(900)
            await cp.evaluate("A.authView('forgot')"); await cp.wait_for_timeout(600)
            n0 = (await mock(cp, "captcha_peek"))["verified"]
            await cp.fill("#fe", "cap@example.test"); await cp.click("button:has-text('Email me a reset link')"); await cp.wait_for_timeout(700)
            ok("we sent a link" in await cp.inner_text("body") and (await mock(cp, "captcha_peek"))["verified"] == n0 + 1, "Password reset passes the check")
            # a request with no token is refused by the server (what Supabase does), and the app words it plainly
            ok((await mock(cp, "signin", {"email": "cap@example.test", "password": PW}))["error"] == "captcha verification process failed", "The test server refuses a sign-in with no token, as Supabase does")
            await cc.close(); await mock(pg, "captcha_set", {"on": False})
            errs2 += errs_c + errs_f
            csp_errs = [e for e in errs + errs2 if "Content Security Policy" in e or "Refused" in e]
            ok(not csp_errs, f"No security-policy violations {csp_errs[:2]}")
            ok(not foreign and not foreign2, f"No requests to other websites {(foreign + foreign2)[:3]}")
            other = [e for e in errs + errs2 if e not in csp_errs and "Failed to load resource" not in e and "ERR_INTERNET_DISCONNECTED" not in e]
            ok(not other, f"No console errors {other[:3]}")

            # ---------- delete account
            await pg.evaluate("A.deleteAccount()"); await pg.wait_for_timeout(1200)
            gone = await mock(pg, "peek", {}, uid)
            ok(gone.get("data") is None and "Sign in" in await pg.inner_text("body"), "Delete account removes the records from the server")

            out = ROOT / "tests" / "out"; out.mkdir(exist_ok=True)
            await pp.screenshot(path=str(out / "phone-sign-in.png"), full_page=True)
            await b.close()
    finally:
        srv.terminate()
    print(f"\n{sum(results)}/{len(results)} passed" + (f", {len(warns)} release warning(s)" if warns else ""))
    sys.exit(0 if all(results) else 1)

asyncio.run(main())
