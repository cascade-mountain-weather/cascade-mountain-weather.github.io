"""Loops (GIF, MP4) from forecast maps, and several figures combined into one. Used by scripts/post_editor.py.

The loop maker page (scripts/post_editor/loops.html) picks the maps with the forecast tools' own catalogs and sends the image
addresses here. MP4 needs `pip install imageio-ffmpeg`; everything else needs pillow and requests.
"""
import html
import io
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha1
from pathlib import Path

import requests
from PIL import Image, ImageDraw, ImageFile, ImageFont, ImageSequence

NAVY = (30, 60, 114)
SHAPES = {"post": (1080, 1350), "reel": (1080, 1920), "square": (1080, 1080)}   # Instagram sizes; anything else keeps the map's shape
MAX_FRAMES = 90
MIN_VIDEO_S = 8          # a short loop is repeated in the video until it is at least this long
HOLD_S = 1.0             # extra time on the last map
HEADERS = {"User-Agent": "Mozilla/5.0 (loop maker)"}


class FigureError(Exception):
    pass


# ---------------------------------------------------------------- getting maps

class Maps:
    """Downloads map images, a few at a time, and keeps them for this session so a second export is quick."""

    def __init__(self, folder, local):
        self.dir, self.local, self.lock = Path(folder), local, threading.Lock()   # local(url): a file of our own site, or None

    def _file(self, url):
        return self.dir / sha1(url.encode()).hexdigest()

    def size(self, url):
        """[width, height] of an image from its first few KB, or None if it is not there."""
        mine = self.local(url)
        if mine or self._file(url).exists():
            im = self.get(url)
            return list(im.size) if im else None
        if not url.startswith("https://"):
            return None
        try:
            with requests.get(url, headers=HEADERS, timeout=15, stream=True) as r:
                if r.status_code != 200:
                    return None
                parser = ImageFile.Parser()
                for chunk in r.iter_content(4096):
                    parser.feed(chunk)
                    if parser.image:
                        return list(parser.image.size)
        except (requests.RequestException, OSError, ValueError):
            pass
        return None

    def get(self, url):
        mine, kept = self.local(url), self._file(url)
        try:
            if mine:
                data = mine.read_bytes()
            elif kept.exists():
                data = kept.read_bytes()
            elif url.startswith("https://"):
                r = requests.get(url, headers=HEADERS, timeout=40)
                if r.status_code != 200:
                    return None
                data = r.content
            else:
                return None
            im = flat(Image.open(io.BytesIO(data)))
        except (requests.RequestException, OSError, ValueError):
            return None
        if not mine and not kept.exists():
            self.dir.mkdir(parents=True, exist_ok=True)
            kept.write_bytes(data)
        return im

    def sizes(self, urls):
        with ThreadPoolExecutor(6) as pool:
            return list(pool.map(self.size, urls[:60]))

    def all(self, urls):
        with ThreadPoolExecutor(4) as pool:
            return list(pool.map(self.get, urls))


def flat(im):
    """RGB, with anything see-through on white."""
    if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
        im = im.convert("RGBA")
        out = Image.new("RGB", im.size, "white")
        out.paste(im, mask=im.getchannel("A"))
        return out
    return im.convert("RGB")


# ---------------------------------------------------------------- drawing

def font(px, bold=False):
    for name in (("segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf") if bold else ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf")):
        try:
            return ImageFont.truetype(name, px)
        except OSError:
            continue
    return ImageFont.load_default(px)


def cut(im, crop):
    """The same pieces of a figure that the forecast tools show (`crop` in assets/model-viewer.js)."""
    if not crop:
        return im
    out = Image.new("RGB", (int(crop["w"]), int(crop["h"])), "white")
    for sx, sy, sw, sh, dx, dy, dw, dh in crop["parts"]:
        piece = im.crop((round(sx), round(sy), round(sx + sw), round(sy + sh)))
        out.paste(piece.resize((max(1, round(dw)), max(1, round(dh))), Image.LANCZOS), (round(dx), round(dy)))
    return out


def strip(im, label, source):
    """A bar under the map (never over it) with the Pacific time and the source."""
    h = max(26, round(im.width * 0.045))
    out = Image.new("RGB", (im.width, im.height + h), NAVY)
    out.paste(im, (0, 0))
    d, pad = ImageDraw.Draw(out), round(h * 0.4)
    big, small = font(round(h * 0.6), True), font(round(h * 0.42))
    mid = im.height + h / 2
    d.text((pad, mid), label, fill="white", font=big, anchor="lm")
    left = pad * 2 + d.textlength(label, font=big)
    while source and left + d.textlength(source, font=small) + pad > im.width:   # shorten rather than overlap
        source = source[:-2].rstrip(" .") + "…" if len(source) > 4 else ""
    d.text((im.width - pad, mid), source, fill=(219, 234, 254), font=small, anchor="rm")
    return out


def fit(im, width):
    return im if im.width <= width else im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)


def on_canvas(im, size):
    """Centered on a navy canvas of an Instagram size, or just trimmed to even numbers (H.264 needs them)."""
    if not size:
        im = fit(im, 1080)
        return im.crop((0, 0, im.width // 2 * 2, im.height // 2 * 2))
    k = min(size[0] / im.width, size[1] / im.height)
    im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    out = Image.new("RGB", size, NAVY)
    out.paste(im, ((size[0] - im.width) // 2, (size[1] - im.height) // 2))
    return out


# ---------------------------------------------------------------- loops

def save_gif(frames, path, durations):
    """One shared palette for every frame, so colors do not flicker. Maps stay crisp (no dithering); photos are dithered."""
    n = len(frames)
    pick = [frames[i] for i in sorted({0, n // 4, n // 2, 3 * n // 4, n - 1})]
    sheet = Image.new("RGB", (pick[0].width, sum(p.height for p in pick)))
    y = 0
    for p in pick:
        sheet.paste(p, (0, y))
        y += p.height
    few = frames[n // 2].resize((200, 200), Image.NEAREST).getcolors(6000)   # a satellite picture has far more colors than a map
    palette = sheet.quantize(256, method=Image.Quantize.MEDIANCUT if few is None else Image.Quantize.FASTOCTREE)
    dither = Image.Dither.FLOYDSTEINBERG if few is None else Image.Dither.NONE
    out = [f.quantize(palette=palette, dither=dither) for f in frames]
    out[0].save(path, "GIF", save_all=True, append_images=out[1:], duration=durations, loop=0, optimize=False)


def save_mp4(frames, path, seconds):
    try:
        import imageio_ffmpeg
    except ImportError:
        raise FigureError("MP4 needs one add-on: run  pip install imageio-ffmpeg  and try again.")
    once = frames + [frames[-1]] * round(HOLD_S / seconds)
    reps = max(1, -(-MIN_VIDEO_S // (len(once) * seconds)))
    raw = [f.tobytes() for f in once]
    out = imageio_ffmpeg.write_frames(str(path), frames[0].size, fps=1 / seconds, codec="libx264", pix_fmt_out="yuv420p", quality=None,
                                      macro_block_size=1, output_params=["-r", "30", "-crf", "18", "-preset", "medium", "-movflags", "+faststart"])
    out.send(None)
    try:
        for _ in range(int(reps)):
            for b in raw:
                out.send(b)
    finally:
        out.close()


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", html.unescape(re.sub(r"<[^>]+>", "", text)).lower()).strip("-")[:80] or "loop"


def make_loop(maps, spec, folder, free_name):
    """Build the loop the page asked for. Returns {name, frames, missing, kb, width, height}."""
    want = spec["frames"]
    if len(want) < 2:
        raise FigureError("Pick at least two times.")
    if len(want) > MAX_FRAMES:
        raise FigureError(f"That is {len(want)} maps. Use a longer timestep or a shorter window ({MAX_FRAMES} at most).")
    kind = "mp4" if spec.get("kind") == "mp4" else "gif"
    seconds = min(3.0, max(0.1, float(spec.get("seconds", 0.5))))
    got = [(im, f["label"]) for im, f in zip(maps.all([f["url"] for f in want]), want) if im]
    if len(got) < 2:
        raise FigureError("Those maps could not be downloaded. Try an older run.")
    size, source = got[0][0].size, html.unescape(re.sub(r"<[^>]+>", "", spec.get("source", "")))
    width, frames = min(1400, max(300, int(spec.get("width", 800)))), []
    for im, label in got:
        im = cut(im if im.size == size else im.resize(size, Image.LANCZOS), spec.get("crop"))
        im = fit(im, 1080 if kind == "mp4" else width)
        if spec.get("strip", True):
            im = strip(im, label, source)
        frames.append(on_canvas(im, SHAPES.get(spec.get("shape"))) if kind == "mp4" else im)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / free_name(folder, slug(spec.get("name", "loop")), "." + kind)
    if kind == "mp4":
        save_mp4(frames, path, seconds)
    else:
        ms = round(seconds * 1000)
        save_gif(frames, path, [ms] * (len(frames) - 1) + [ms + round(HOLD_S * 1000)])
    return {"name": path.name, "frames": len(frames), "missing": len(want) - len(frames), "kb": path.stat().st_size // 1000,
            "width": frames[0].width, "height": frames[0].height}


# ---------------------------------------------------------------- several figures as one

def combine(paths, stacked, gap, folder, free_name):
    """Side by side at one height, or stacked at one width. Loops stay loops if they have the same number of frames."""
    if not 2 <= len(paths) <= 4:
        raise FigureError("Pick two to four figures.")
    sets, times = [], None
    for p in paths:
        im = Image.open(p)
        n = getattr(im, "n_frames", 1)
        if n > 1:
            steps = [f.info.get("duration", 400) or 400 for f in ImageSequence.Iterator(im)]
            if times and len(times) != n:
                raise FigureError(f"Those loops have {len(times)} and {n} frames. Make them with the same times and timestep to combine them.")
            times = times or steps
            sets.append([flat(f.copy()) for f in ImageSequence.Iterator(im)])
        else:
            from PIL import ImageOps
            sets.append([flat(ImageOps.exif_transpose(im))])
    side = max(s[0].width if stacked else s[0].height for s in sets)
    scale = [side / (s[0].width if stacked else s[0].height) for s in sets]
    gap = min(80, max(0, int(gap)))
    total = sum((s[0].height if stacked else s[0].width) * k for s, k in zip(sets, scale))
    shrink = min(1, (1400 if times else 3000) / max(total, side))
    sizes = [(round(s[0].width * k * shrink), round(s[0].height * k * shrink)) for s, k in zip(sets, scale)]
    if stacked:
        full = (max(w for w, _ in sizes), sum(h for _, h in sizes) + gap * (len(sizes) - 1))
    else:
        full = (sum(w for w, _ in sizes) + gap * (len(sizes) - 1), max(h for _, h in sizes))
    frames = []
    for i in range(len(times or [0])):
        out, at = Image.new("RGB", full, "white"), 0
        for s, (w, h) in zip(sets, sizes):
            out.paste(s[i if len(s) > 1 else 0].resize((w, h), Image.LANCZOS), (0, at) if stacked else (at, 0))
            at += (h if stacked else w) + gap
        frames.append(out)
    name = free_name(folder, slug("-".join(p.stem for p in paths))[:60], ".gif" if times else ".png")
    if times:
        save_gif(frames, folder / name, times)
    else:
        frames[0].save(folder / name, "PNG", optimize=True)
    return name
