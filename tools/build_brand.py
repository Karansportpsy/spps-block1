"""Rebuild the logo and app icons from the original artwork (brand/logo-source.png).
Removes the faint background residue left around the panel, keeps the panel's own anti-aliased edge,
and exports at high resolution so the logo stays sharp on high-density phone screens.
Usage: python3 tools/build_brand.py"""
import pathlib
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = pathlib.Path(__file__).resolve().parent.parent
src = np.array(Image.open(ROOT / "brand/logo-source.png").convert("RGBA")).astype(np.float32)
a = src[..., 3]

# 1. Keep only the logo panel: the largest solid region, grown by 3 px so its soft edge survives.
solid = a >= 64
lab, n = ndimage.label(solid)
sizes = ndimage.sum(solid, lab, range(1, n + 1))
panel = lab == (1 + int(np.argmax(sizes)))
panel = ndimage.binary_fill_holes(panel)
keep = ndimage.binary_dilation(panel, iterations=3)
a = np.where(keep, a, 0)
# 2. Inside the panel the artwork is ~253/255 opaque; make it fully opaque so backgrounds never show through.
a = np.where(panel & (a >= 230), 255, a)
src[..., 3] = a
img = Image.fromarray(src.clip(0, 255).astype(np.uint8), "RGBA")
x0, y0, x1, y1 = img.getchannel("A").point(lambda v: 255 if v >= 8 else 0).getbbox()
pad = 6
img = img.crop((max(0, x0 - pad), max(0, y0 - pad), min(img.width, x1 + pad), min(img.height, y1 + pad)))

# 3. Logo for the app: 1200 px wide (about 4x its largest on-screen size).
W = 1200
logo = img.resize((W, round(img.height * W / img.width)), Image.LANCZOS)
logo.save(ROOT / "public/logo.webp", "WEBP", quality=92, alpha_quality=100, method=6)
logo.save(ROOT / "brand/logo-1200.png", optimize=True)

# 4. App icons: logo on the navy gradient used before.
def icon(size, width_frac):
    top, bot = np.array([11, 37, 85]), np.array([12, 57, 106])
    t = np.linspace(0, 1, size)[:, None, None]
    bg = Image.fromarray(np.broadcast_to(top + (bot - top) * t, (size, size, 3)).astype(np.uint8), "RGB").convert("RGBA")
    w = round(size * width_frac)
    l = img.resize((w, round(img.height * w / img.width)), Image.LANCZOS)
    bg.alpha_composite(l, ((size - l.width) // 2, (size - l.height) // 2))
    return bg.convert("RGB")

out = ROOT / "public/icons"
icon(512, .86).save(out / "icon-512.png", optimize=True)
icon(192, .86).save(out / "icon-192.png", optimize=True)
icon(180, .86).save(out / "apple-touch-icon.png", optimize=True)
icon(512, .66).save(out / "maskable-512.png", optimize=True)   # stays inside Android's safe circle
icon(32, .94).save(out / "favicon-32.png", optimize=True)
print("logo", logo.size, "->", (ROOT / "public/logo.webp").stat().st_size // 1024, "KB")
