"""Plain local server that applies public/_headers (the headers Cloudflare serves), so the app runs under production rules.
Usage: python3 tests/serve.py [port]"""
import sys, fnmatch, http.server, functools, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
def parse_headers(text):
    out, cur = [], None
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"): continue
        if not line[0].isspace(): cur = line.strip(); continue
        n, v = line.strip().split(":", 1); out.append({"path": cur, "name": n.strip(), "value": v.strip()})
    return out
HEADERS = parse_headers((PUB / "_headers").read_text())
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".webp": "image/webp"}
    def end_headers(self):
        p = self.path.split("?")[0]
        for h in HEADERS:
            if h["name"] == "Strict-Transport-Security": continue
            if fnmatch.fnmatch(p, h["path"]): self.send_header(h["name"], h["value"])
        super().end_headers()
    def log_message(self, *a): pass
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(H, directory=str(PUB))).serve_forever()
