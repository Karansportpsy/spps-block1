"""End-to-end checks for the cloud build (email sign-in + end-to-end encrypted sync), run under the same security
headers as Render, against an in-memory stand-in for Supabase (tests/mock_server.py + tests/mock-supabase.js).
Requires: pip install playwright pyyaml && playwright install chromium
Run:      python3 tests/e2e.py"""
import asyncio, subprocess, sys, time, pathlib, re, json
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8766
U = f"http://127.0.0.1:{PORT}/"
FIXTURE = (ROOT / "tests" / "demo-fixture.js").read_text()
EMAIL, PW, PASS = "karan@example.test", "sign-in-pass-1", "correct horse battery"
results, warns = [], []
def warn(cond, msg):
    if not cond: warns.append(msg); print("WARN " + msg)
def ok(cond, msg):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + msg)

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
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
            pg = await ctx.new_page(); errs, foreign = [], []; watch(pg, errs, foreign)

            # ---------- static checks
            html = (ROOT / "public" / "index.html").read_text()
            ok(not re.search(r"A\.demo|Demo Athlete|fictional", html, re.I), "No demo data code shipped in public/")
            ok("fonts.googleapis" not in html and "gstatic" not in html, "No Google Fonts dependency")
            appv = re.search(r'APP_VERSION="([^"]+)"', html).group(1)
            swv = re.search(r'VERSION = "spps-block1-v([^"]+)"', (ROOT / "public" / "sw.js").read_text()).group(1)
            ok(appv == swv, f"App version {appv} matches service worker version {swv}")
            cfgjs = (ROOT / "public" / "config.js").read_text()
            ok("sb_publishable_" in cfgjs and "service_role" not in cfgjs and "sb_secret" not in cfgjs, "Only the publishable key is shipped")
            r = await pg.request.get(U); csp = r.headers.get("content-security-policy", "")
            ok("connect-src 'self' https://nvacgolfvkfaaispcsol.supabase.co" in csp and "frame-ancestors 'none'" in csp, "CSP allows only this app and its Supabase project")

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
            await pg.fill("input[name=practitioner]", "Karan Singh"); await pg.click("form >> text=Save"); await pg.wait_for_timeout(200)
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
            await pg.add_script_tag(content=FIXTURE)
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
            ok(await pg.evaluate(f"db.sessions.find(x=>x.id==='{sid}').dueTime") == "16:30" and "4:30" in await pg.inner_text("body"), "Follow-up time is saved and shown with the date")
            await pg.evaluate(f"A.editSession('{sid}')"); await pg.wait_for_timeout(200)
            await pg.fill("#sedit input[name=dueTime]", ""); await pg.click("#sedit >> text=Save changes"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate(f"db.sessions.find(x=>x.id==='{sid}').dueTime") == "", "Time can be left empty (date only)")
            await pg.evaluate("A.cancelEdit()")
            await pg.evaluate(f"A.doneStep('{sid}')"); await pg.wait_for_timeout(300)
            body = await pg.inner_text("body")
            ok("Locked" in body and await pg.locator(f"button[onclick=\"A.editSession('{sid}')\"]").count() == 0 and "Reopen" not in body, "A session marked done shows Locked, with no Edit and no Reopen")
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
            await pg.evaluate("db.assessments=db.assessments.filter(q=>q.instrument!=='Pre-shot routine');S.asMode='single';render()")
            # loaded records are cleaned: real data unchanged, hand-made files cannot inject markup
            same = await pg.evaluate("(()=>{const a=JSON.stringify(db);return JSON.stringify(hydrate(JSON.parse(a)))===a})()")
            ok(same, "Cleaning loaded records leaves genuine records exactly as they were")
            r = await pg.evaluate("""(()=>{const o=hydrate({athletes:[{id:"q');window.__x=9;('",name:"Evil",goals:"g"}],sessions:[{id:"s1",athleteId:"q');window.__x=9;('",date:"<b>",due:"x",dueTime:"<i>",mood:"<img>"}],
              assessments:[{id:"a1",athleteId:"b",instrument:"M",score:"<img src=x>",importance:"9"},{id:"a2",athleteId:"b",instrument:"M",score:"4",importance:"<x>",kind:"profile"}],comps:[{id:"c1",athleteId:"b",name:"C",date:"2026-01-01",priority:"<x>"}]});
              const a=o.athletes[0],s=o.sessions[0];return [/^[a-z0-9]+$/.test(a.id),s.athleteId===a.id,s.date,s.due,s.dueTime,s.mood,o.assessments.length,o.assessments[0].score,'kind' in o.assessments[0],o.comps[0].priority,Array.isArray(a.goals),typeof a.consent]})()""")
            ok(r == [True, True, "", "", "", None, 1, 4, False, "B", True, "object"], f"Hand-made backup values are made safe ({r})")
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
            await pg.evaluate(f"A.tab('summary')"); await pg.wait_for_timeout(300)
            ok("Athlete saw it first" in await pg.inner_text(".main") and "approved this time: Readiness to train or compete, Mood they reported in sessions" in await pg.inner_text(".main"), "Share log lists approval and athlete sight")
            await pg.evaluate(f"(()=>{{const a=db.athletes.find(x=>x.id==='{said}');a.consent.fields={{goals:true,concerns:false,readiness:true,support:true}};db.shares=db.shares.filter(s=>s.athleteId!=='{said}');S.pending=null;render()}})()")
            # athlete screen: goals, mood, scores in plain words, agreed steps, note for the athlete; private note never shown
            await pg.evaluate(f"S.pending=null;S.edit=null;A.go('athlete','{said}','sessions')"); await pg.wait_for_timeout(300)
            n0 = await pg.evaluate(f"db.sessions.filter(s=>s.athleteId==='{said}').length")
            await pg.fill("textarea[name=note]", "PRIVATE-SECRET-123 only for me")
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
            await pg.emulate_media(media="screen")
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
            # calendar marks held sessions, follow-ups and competitions as separate dots
            r = await pg.evaluate("""(()=>{const t=today(),id=db.athletes[0].id;S.cal=null;
              db.sessions.push({id:uid(),athleteId:id,date:t,note:'x',mood:null,nextStep:'Calendar follow-up',cue:'',due:addDays(t,1),dueTime:'09:30',done:false});
              db.comps.push({id:uid(),athleteId:id,name:'Cal comp',date:addDays(t,1),end:addDays(t,2),priority:'B',plan:null,review:null});
              const doc=new DOMParser().parseFromString(calCard(),'text/html'),lab=d=>[...doc.querySelectorAll('.cal button')].find(b=>(b.getAttribute('aria-label')||'').startsWith(fmt(d)));
              const x=lab(t),y=lab(addDays(t,1)),z=lab(addDays(t,2));
              S.calDay=addDays(t,1);const det=calCard().includes('9:30')&&calCard().includes('Calendar follow-up')&&calCard().includes('Cal comp');S.calDay=null;
              db.sessions=db.sessions.filter(q=>q.note!=='x'||q.nextStep!=='Calendar follow-up');db.comps=db.comps.filter(c=>c.name!=='Cal comp');
              return {today:x.querySelectorAll('.ds').length,fu:y.querySelectorAll('.dd').length,comp:[y.querySelectorAll('.dc').length,z.querySelectorAll('.dc').length],tint:y.className.includes('cr'),det}})()""")
            ok(r["today"] == 1 and r["fu"] == 1 and r["comp"] == [1, 1], "Calendar shows dots for sessions held, follow-ups and each competition day")
            ok(r["tint"] and r["det"], "Calendar tints multi-day events and the day view lists follow-up time and competition")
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
            ok("LEGAL_VERSION" in cached, "Visiting a legal page does not overwrite the cached app")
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
