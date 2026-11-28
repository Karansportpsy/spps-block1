"""End-to-end checks for the production build, run under the same security headers as Render.
Requires: pip install playwright pyyaml && playwright install chromium
Run:      python3 tests/e2e.py"""
import asyncio, subprocess, sys, time, pathlib, re
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8765
U = f"http://127.0.0.1:{PORT}/"
FIXTURE = (ROOT / "tests" / "demo-fixture.js").read_text()
results = []
def ok(cond, msg):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + msg)

async def main():
    srv = subprocess.Popen([sys.executable, str(ROOT / "tests" / "serve.py"), str(PORT)])
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
            pg = await ctx.new_page()
            errs, foreign = [], []
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
            pg.on("request", lambda r: foreign.append(r.url) if not r.url.startswith(U) and not r.url.startswith(("data:", "blob:")) else None)
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept("DELETE" if d.type == "prompt" else None)))

            await pg.goto(U); await pg.wait_for_timeout(800)
            body = await pg.inner_text("body")
            ok("Get set up" in body and "0 of 4 done" in body, "First run shows the setup checklist")
            ok(not re.search(r"demo|fictional", body, re.I), "No demo or fictional wording in the app")
            html = (ROOT / "public" / "index.html").read_text()
            ok(not re.search(r"A\.demo|Demo Athlete|fictional", html, re.I), "No demo data code shipped in public/")
            ok("fonts.googleapis" not in html and "gstatic" not in html, "No Google Fonts dependency")
            appv = re.search(r'APP_VERSION="([^"]+)"', html).group(1)
            swv = re.search(r'VERSION = "spps-block1-v([^"]+)"', (ROOT / "public" / "sw.js").read_text()).group(1)
            ok(appv == swv, f"App version {appv} matches service worker version {swv}")

            # service worker + offline
            await pg.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.controller !== null || (navigator.serviceWorker.ready && true)", timeout=10000)
            await pg.evaluate("navigator.serviceWorker.ready")
            await pg.reload(); await pg.wait_for_timeout(500)
            ok(await pg.evaluate("!!navigator.serviceWorker.controller"), "Service worker controls the page")
            for path in ["manifest.webmanifest", "icons/icon-192.png", "icons/maskable-512.png", "logo.webp", "fonts/poppins-latin-600-normal.woff2", "sw.js"]:
                r = await pg.request.get(U + path); ok(r.status == 200, f"{path} served")
            r = await pg.request.get(U); csp = r.headers.get("content-security-policy", "")
            ok("connect-src 'self'" in csp and "frame-ancestors 'none'" in csp, "Security headers present (CSP)")

            # setup flow -> real use
            await pg.click("text=Open Settings"); await pg.fill("input[name=practitioner]", "Karan Singh"); await pg.click("text=Save"); await pg.wait_for_timeout(200)
            await pg.click(".nb >> text=Today"); await pg.wait_for_timeout(200)
            ok("1 of 4 done" in await pg.inner_text("body"), "Checklist ticks off the name step")
            await pg.click("text=Add athlete"); await pg.fill("input[name=name]", "A. Athlete"); await pg.fill("input[name=sport]", "Archery"); await pg.click("text=Create record"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.athletes.length") == 1, "First athlete created")

            # offline start
            await ctx.set_offline(True)
            await pg.reload(); await pg.wait_for_timeout(800)
            ok("A. Athlete" in await pg.inner_text("body") or await pg.evaluate("db.athletes.length") == 1, "Opens and shows records while offline")
            await ctx.set_offline(False)

            # regression pass with test-only fixture records
            await pg.add_script_tag(content=FIXTURE)
            await pg.evaluate("window.__loadDemo()"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("db.athletes.length") == 5, "Fixture loaded for regression checks")
            c = await pg.evaluate("db.athletes.find(a=>a.name==='Demo Athlete C').id")
            fl = await pg.evaluate(f"attention(ath('{c}')).map(x=>x.lvl+':'+x.txt)")
            ok(any(x.startswith("bad:Junior nationals heat") for x in fl), "Competition flag still works")
            a1 = await pg.evaluate("db.athletes.find(a=>a.name==='Demo Athlete A').id")
            await pg.evaluate(f"A.go('athlete','{a1}','assess')"); tid = await pg.evaluate("db.tools[1].id")
            await pg.evaluate(f"A.reOpen('{tid}')"); await pg.fill("input[name=v0]", "58"); await pg.click("text=Save results"); await pg.wait_for_timeout(150)
            ok("saved" in (await pg.inner_text("#toastMsg")).lower(), "Questionnaire results still save")
            await pg.evaluate("A.go('settings')"); await pg.fill("#np", "correct horse"); await pg.fill("#np2", "correct horse"); await pg.click("text=Turn on encryption"); await pg.wait_for_timeout(2500)
            raw = await pg.evaluate("localStorage.getItem('spps_block1_v1')")
            ok(raw.startswith('{"enc":1') and "Demo Athlete" not in raw, "Encryption still works")
            await pg.reload(); await pg.fill("#pw", "correct horse"); await pg.click("#unb"); await pg.wait_for_timeout(2500)
            ok(await pg.evaluate("db.athletes.length") == 5, "Unlock after reload")
            await pg.click(".top .tt"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.dataset.theme") == "light", "Theme switch still works")
            await pg.evaluate("A.go('settings')"); ok("version 1.0.0" in await pg.inner_text("body"), "Version shown in Settings")

            csp_errs = [e for e in errs if "Content Security Policy" in e or "Refused" in e]
            ok(not csp_errs, f"No security-policy violations {csp_errs[:2]}")
            ok(not foreign, f"No requests to other websites {foreign[:3]}")
            ok(not [e for e in errs if e not in csp_errs], f"No console errors {errs[:3]}")

            # phone layout
            ph = await b.new_context(viewport={"width": 390, "height": 844}); pp = await ph.new_page()
            await pp.goto(U); await pp.wait_for_timeout(500)
            ok(await pp.evaluate("document.documentElement.scrollWidth") <= 390, "First-run screen fits a phone")
            out = ROOT / "tests" / "out"; out.mkdir(exist_ok=True)
            await pp.screenshot(path=str(out / "phone-first-run.png"), full_page=True)
            await pg.evaluate("A.go('home')"); await pg.screenshot(path=str(out / "desktop-home.png"))
            await b.close()
    finally:
        srv.terminate()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)

asyncio.run(main())
