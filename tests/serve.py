"""Local server that applies the same headers as render.yaml, so tests run under production rules.
Usage: python3 tests/serve.py [port]"""
import sys, fnmatch, http.server, functools, yaml, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
cfg = yaml.safe_load((ROOT / "render.yaml").read_text())["services"][0]
HEADERS = cfg.get("headers", [])
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".webp": "image/webp"}
    def end_headers(self):
        p = self.path.split("?")[0]
        p = "/index.html" if p == "/" else p
        for h in HEADERS:
            if h["name"] == "Strict-Transport-Security": continue
            if fnmatch.fnmatch(p, h["path"]): self.send_header(h["name"], h["value"])
        super().end_headers()
    def log_message(self, *a): pass
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(H, directory=str(ROOT / cfg["staticPublishPath"]))).serve_forever()
