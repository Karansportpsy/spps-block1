"""Test server: serves public/ the way Cloudflare Pages does (public/_headers, and its clean addresses: /x.html and
/x/index.html redirect with 307 to /x and /x/, and /x serves x.html) AND a small in-memory stand-in for Supabase at /__mock/*.
The stand-in copies the real database rules that matter to the app: one encrypted vault per user, optimistic
version check (version_conflict), last-20 history, email confirmation before sign-in.
Usage: python3 tests/mock_server.py [port]"""
import sys, re, json, fnmatch, http.server, functools, pathlib, threading, uuid, datetime
ROOT = pathlib.Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
def parse_headers(text):
    """Cloudflare Pages _headers: an unindented line is an address pattern, indented "Name: value" lines below it apply to it."""
    out, cur = [], None
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"): continue
        if not line[0].isspace(): cur = line.strip(); continue
        n, v = line.strip().split(":", 1); out.append({"path": cur, "name": n.strip(), "value": v.strip()})
    return out
HEADERS = parse_headers((PUB / "_headers").read_text())
MOCK_CLIENT = (ROOT / "tests" / "mock-supabase.js").read_bytes()
LOCK = threading.Lock()
DB = {"users": {}, "vaults": {}, "history": [], "hid": 0, "legal": [], "subs": {}, "rems": [], "captcha": False, "used": [], "capn": 0}
now = lambda: datetime.datetime.now(datetime.timezone.utc).isoformat()

def cap_ok(body):
    """Stands in for Supabase's CAPTCHA check: when switched on, a request needs a token that has not been used before."""
    if not DB["captcha"]: return True
    t = body.get("captchaToken")
    if not t or t in DB["used"]: return False
    DB["used"].append(t); DB["capn"] += 1; return True

CAP_ERR = {"error": "captcha verification process failed"}

def op(name, body, uid):
    u = DB["users"]
    if name == "captcha_set":  # test helper
        DB["captcha"] = bool(body.get("on")); return {"ok": True}
    if name == "captcha_peek":  # test helper
        return {"on": DB["captcha"], "verified": DB["capn"], "used": list(DB["used"])}
    if name in ("signup", "signin", "resend", "reset") and not cap_ok(body): return CAP_ERR
    if name in ("resend", "reset"): return {"ok": True}
    if name == "signup":
        if body["email"] in u: return {"error": "User already registered"}
        u[body["email"]] = {"id": str(uuid.uuid4()), "password": body["password"], "confirmed": False, "meta": body.get("data") or {}}; return {"ok": True}
    if name == "confirm":  # test helper: stands in for clicking the email link
        u[body["email"]]["confirmed"] = True; return {"ok": True}
    if name == "signin":
        x = u.get(body["email"])
        if not x or x["password"] != body["password"]: return {"error": "Invalid login credentials"}
        if not x["confirmed"]: return {"error": "Email not confirmed"}
        return {"user": {"id": x["id"], "email": body["email"], "user_metadata": x["meta"]}}
    if name == "setpw":
        for e, x in u.items():
            if x["id"] == uid:
                if body.get("password"): x["password"] = body["password"]
                if body.get("data"): x["meta"] = {**x["meta"], **body["data"]}
                return {"user": {"id": x["id"], "email": e, "user_metadata": x["meta"]}}
        return {"error": "not_authenticated"}
    if not uid: return {"error": "not_authenticated"}
    if name == "get_vault":
        return {"data": DB["vaults"].get(uid)}
    if name == "save_vault":
        cur = DB["vaults"].get(uid); exp = body["p_expected_version"]
        if (cur is None and exp != 0) or (cur is not None and cur["version"] != exp):
            return {"error": "version_conflict"}
        if cur is not None:
            DB["hid"] += 1; DB["history"].append({"id": DB["hid"], "user_id": uid, **{k: cur[k] for k in ("version", "envelope")}, "saved_at": cur["updated_at"]})
            mine = [h for h in DB["history"] if h["user_id"] == uid]
            for h in mine[:-20]: DB["history"].remove(h)
        v = (cur["version"] if cur else 0) + 1
        DB["vaults"][uid] = {"envelope": body["p_envelope"], "version": v, "updated_at": now(), "updated_by_device": body.get("p_device")}
        return {"data": v}
    if name == "history":
        return {"data": sorted([{k: h[k] for k in ("id", "version", "saved_at")} for h in DB["history"] if h["user_id"] == uid], key=lambda h: -h["version"])[:20]}
    if name == "history_one":
        h = next((h for h in DB["history"] if h["user_id"] == uid and h["id"] == body["id"]), None)
        return {"data": h and {k: h[k] for k in ("envelope", "version", "saved_at")}}
    if name == "delete_vault":
        DB["vaults"].pop(uid, None); DB["history"] = [h for h in DB["history"] if h["user_id"] != uid]; return {"ok": True}
    if name == "delete_account":
        op("delete_vault", {}, uid); DB["subs"] = {k: v for k, v in DB["subs"].items() if v["uid"] != uid}; DB["rems"] = [r for r in DB["rems"] if r["uid"] != uid]; DB["legal"] = [r for r in DB["legal"] if r["user_id"] != uid]
        for e in [e for e, x in u.items() if x["id"] == uid]: del u[e]
        return {"ok": True}
    if name == "legal_insert":
        DB["legal"].append({**{k: body.get(k) for k in ("doc_version", "accepted_at", "device")}, "user_id": uid, "recorded_at": now()}); return {"ok": True}
    if name == "legal_peek":
        return {"data": [r for r in DB["legal"] if r["user_id"] == uid]}
    if name == "push_key":
        return {"data": "BHC8hYIc6wi5-epYfg5_CNF0KDVcO1H5AM-TWVoP3OhmvXIKm6kNIvZHuyMuD85uj8fF7_5sjuDfHvEKPi7oxWk"}
    if name == "push_register":  # an endpoint moves to the newest account that registers it
        DB["subs"].pop(body["p_endpoint"], None); DB["rems"] = [r for r in DB["rems"] if r["endpoint"] != body["p_endpoint"]]
        DB["subs"][body["p_endpoint"]] = {"uid": uid, "p256dh": body["p_p256dh"], "auth": body["p_auth"]}; return {"data": None}
    if name == "push_unregister":
        if DB["subs"].get(body["p_endpoint"], {}).get("uid") == uid:
            del DB["subs"][body["p_endpoint"]]; DB["rems"] = [r for r in DB["rems"] if r["endpoint"] != body["p_endpoint"]]
        return {"data": None}
    if name == "push_sync":
        ep, items = body["p_endpoint"], body["p_items"]
        if DB["subs"].get(ep, {}).get("uid") != uid: return {"error": "not_subscribed"}
        if not isinstance(items, list) or len(items) > 300: return {"error": "bad_items"}
        DB["rems"] = [r for r in DB["rems"] if not (r["endpoint"] == ep and r["uid"] == uid and not r["key"].startswith("test:"))]
        n = 0
        for i in items:
            if not i.get("key") or not i.get("title") or any(r["endpoint"] == ep and r["key"] == i["key"] for r in DB["rems"]): continue
            DB["rems"].append({"uid": uid, "endpoint": ep, "key": i["key"][:120], "at": i["at"], "grace": max(60, min(86400, i["grace"])), "title": i["title"][:80], "body": (i.get("body") or "")[:160], "go": "notifs" if i.get("go") == "notifs" else "home"}); n += 1
        return {"data": n}
    if name == "push_peek":  # test helper: what the server holds for push
        return {"data": {"subs": [{"endpoint": k, **v} for k, v in DB["subs"].items() if v["uid"] == uid], "rems": [r for r in DB["rems"] if r["uid"] == uid]}}
    if name == "peek":  # test helper: what the server actually stores
        return {"data": DB["vaults"].get(uid)}
    return {"error": "unknown op " + name}

class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".webp": "image/webp"}
    def end_headers(self):
        p = getattr(self, "asked", None) or self.path.split("?")[0]
        for h in HEADERS:
            if h["name"] == "Strict-Transport-Security": continue
            if fnmatch.fnmatch(p, h["path"]): self.send_header(h["name"], h["value"])
        super().end_headers()
    def clean_address(self):
        """Cloudflare Pages: True when a redirect was sent; may point self.path at the .html file it serves."""
        p, _, q = self.path.partition("?"); self.asked = p; qs = "?" + q if q else ""
        if p.endswith("/index.html"): to = p[:-len("index.html")]
        elif p.endswith(".html") and (PUB / p.lstrip("/")).is_file(): to = p[:-len(".html")]
        else:
            if p != "/" and "." not in p.rsplit("/", 1)[-1] and (PUB / (p.lstrip("/") + ".html")).is_file(): self.path = p + ".html" + qs
            return False
        self.send_response(307); self.send_header("Location", to + qs); self.send_header("Content-Length", "0"); self.end_headers(); return True
    def do_HEAD(self):
        if not self.clean_address(): super().do_HEAD()
    def do_GET(self):
        if self.clean_address(): return
        if self.path.split("?")[0] == "/config.js":  # the real file carries the Turnstile site key; tests run with the check off unless they switch it on
            data = re.sub(r'turnstileSiteKey:\s*"[^"]*"', 'turnstileSiteKey: ""', (PUB / "config.js").read_text()).encode()
            self.send_response(200); self.send_header("Content-Type", "text/javascript"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data); return
        if self.path.startswith("/vendor/supabase-"):
            self.send_response(200); self.send_header("Content-Type", "text/javascript"); self.end_headers(); self.wfile.write(MOCK_CLIENT); return
        super().do_GET()
    def do_POST(self):
        if not self.path.startswith("/__mock/"): self.send_error(404); return
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        with LOCK: out = op(self.path[8:], body, self.headers.get("X-User") or "")
        data = json.dumps(out).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def log_message(self, *a): pass

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(H, directory=str(PUB))).serve_forever()
