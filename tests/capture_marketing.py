"""Captures real SPPS screens filled with invented athletes, for the landing page. Test-only; uses the mock backend.
Run: python3 tests/capture_marketing.py  -> public/img/landing/*.webp"""
import asyncio, subprocess, sys, time, pathlib
from playwright.async_api import async_playwright
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8767; U = f"http://127.0.0.1:{PORT}/"
OUT = ROOT / "public" / "img" / "landing"; OUT.mkdir(parents=True, exist_ok=True)
FIXTURE = (ROOT / "tests" / "demo-fixture.js").read_text()
NAMES = {"Demo Athlete A": "Aarav Mehta", "Demo Athlete B": "Simran Kaur", "Demo Athlete C": "Rhea Das", "Demo Athlete D": "Kabir Singh"}
EMAIL, PW, PASS = "neha@example.test", "sign-in-pass-1", "correct horse battery"

async def ready(pg):
    await pg.goto(U); await pg.wait_for_timeout(600)
    await pg.evaluate("""([e,p])=>fetch('/__mock/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:e,password:p,data:{legal_version:LEGAL_VERSION}})}).then(()=>fetch('/__mock/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:e})}))""", [EMAIL, PW])
    await pg.fill("#ie", EMAIL); await pg.fill("#ip", PW); await pg.click("button:has-text('Sign in')"); await pg.wait_for_timeout(800)
    if await pg.locator("#np").count():
        await pg.fill("#np", PASS); await pg.fill("#np2", PASS); await pg.check("input[name=ack]"); await pg.click("button:has-text('Create my encrypted record')")
    else:
        await pg.fill("#pw", PASS); await pg.click("#unb")
    await pg.wait_for_timeout(2500)
    await pg.add_script_tag(content=FIXTURE); await pg.evaluate("window.__loadDemo()")
    await pg.evaluate("""(m)=>{db.athletes.forEach(a=>{if(m[a.name])a.name=m[a.name]});db.settings.practitioner="Neha Sharma";
      const s=JSON.stringify(db).replace(/Demo record \\(fictional\\)\\.?/g,"").replace(/fictional|demo/gi,"");render()}""", NAMES)
    await pg.wait_for_timeout(400)
    await pg.add_style_tag(content="#toast{display:none!important}")

def webp(png, name, w):
    im = Image.open(png).convert("RGB"); im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    im.save(OUT / name, "WEBP", quality=86, method=6); print(name, im.size, (OUT / name).stat().st_size // 1024, "KB")

async def main():
    srv = subprocess.Popen([sys.executable, str(ROOT / "tests" / "mock_server.py"), str(PORT)]); time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            d = await b.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=2)
            pg = await d.new_page(); await ready(pg)
            await pg.evaluate("A.go('home')"); await pg.wait_for_timeout(500)
            await pg.screenshot(path="/tmp/dash-desktop.png"); webp("/tmp/dash-desktop.png", "dash-desktop.webp", 1600)
            a1 = await pg.evaluate("db.athletes.find(a=>a.name==='Aarav Mehta').id")
            await pg.evaluate(f"A.go('athlete','{a1}','overview')"); await pg.wait_for_timeout(500)
            await pg.screenshot(path="/tmp/athlete-desktop.png"); webp("/tmp/athlete-desktop.png", "athlete-desktop.webp", 1600)
            ph = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, user_agent="Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile")
            pp = await ph.new_page(); await ready(pp)
            await pp.evaluate("A.go('home')"); await pp.wait_for_timeout(500)
            await pp.screenshot(path="/tmp/dash-phone.png"); webp("/tmp/dash-phone.png", "dash-phone.webp", 600)
            await b.close()
    finally:
        srv.terminate()

asyncio.run(main())
