"""Instagram slides (1080x1920) for the weekly forecast, the Monday recap and storm alerts.

    python scripts/instagram_slides.py 2026-12-24            # forecast Reel: hook, snow map, where to go, figures, closing
    python scripts/instagram_slides.py 2026-12-24 --recap    # were we too high, too low or just right? after Monday's scoring
    python scripts/instagram_slides.py --alert data/instagram/alert-2026-12-26.yml

The date is the post's (Thursday). Snow totals come from assets/images/YYYYMMDD_fx/ours.json and the recap from
assets/data/evaluation.json, the numbers the site itself shows. The words come from data/instagram/YYYY-MM-DD.yml (copy
TEMPLATE.yml), written from the post and approved by the author. Nothing is estimated here: a zone without a number is left off.
With `video:` set to a ski clip, the first and last slides are short silent videos with the words over the clip (needs ffmpeg).
Slides, caption.txt and script.txt go to data/instagram/out/ (git-ignored, never published on the site).

The two maps follow forecast-office graphics (solid header with the dates, flat labels, a key); the other slides are centered
words on navy or on a photo.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path

import yaml
from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "instagram"
W, H = 1080, 1920
HEAD, FOOT = 380, 1576                 # the maps' header ends and footer starts here
TOP, BOTTOM = 250, 1580                # the other slides stay between these; Instagram's own buttons cover the rest
NAVY, NAVY2, WHITE, PALE, AMBER = (22, 42, 82), (14, 27, 56), (255, 255, 255), (203, 220, 243), (245, 158, 11)
INK, MUTED = (24, 32, 48), (85, 99, 122)
GREEN, BLUE, RUST, RED = (21, 115, 71), (42, 82, 152), (168, 66, 24), (180, 50, 40)
BOX = (-124.9, 45.05, -119.6, 49.05)   # the basemap's box (build_instagram_basemap.py)
MAP_Y, MAP_H = HEAD, 1196
SITE = "cascademountainweather.com"
# snowfall colors by the middle of the range: (from this many inches, key label, fill, text)
AMOUNTS = [(0, "0–2", (232, 238, 245), INK), (2, "2–4", (196, 218, 240), INK), (4, "4–8", (140, 184, 228), INK),
           (8, "8–12", (52, 112, 184), WHITE), (12, "12–18", (28, 74, 146), WHITE), (18, "18–24", (70, 46, 130), WHITE),
           (24, "24+", (122, 38, 128), WHITE)]

# site: (lat, lon, label, card center x, card center y on the map)
ZONES = {
    "Mt. Baker": (48.857, -121.667, "Mt. Baker", 440, 80),
    "Washington Pass": (48.524, -120.646, "Washington Pass", 930, 74),
    "Hurricane Ridge": (47.97, -123.498, "Hurricane Ridge", 160, 440),
    "Stevens Pass": (47.745, -121.089, "Stevens Pass", 930, 285),
    "Snoqualmie Pass": (47.428, -121.416, "Snoqualmie", 440, 455),
    "Blewett Pass": (47.35, -120.58, "Blewett Pass", 930, 429),
    "Mission Ridge": (47.29, -120.40, "Mission Ridge", 930, 640),
    "Crystal": (46.935, -121.475, "Crystal", 440, 605),
    "Paradise": (46.786, -121.736, "Paradise", 330, 760),
    "White Pass": (46.638, -121.391, "White Pass", 800, 870),
    "Mt. Hood": (45.331, -121.711, "Mt. Hood", 380, 1010),
}


def font(size, weight="b"):
    names = {"b": ("segoeuib.ttf", "DejaVuSans-Bold.ttf"), "s": ("seguisb.ttf", "DejaVuSans-Bold.ttf"),
             "r": ("segoeui.ttf", "DejaVuSans.ttf")}[weight]
    for n in names:
        try:
            return ImageFont.truetype(n, size)
        except OSError:
            pass
    sys.exit("No usable font found (Segoe UI or DejaVu Sans).")


def wrap(d, s, f, width):
    lines, line = [], ""
    for word in str(s).split():
        t = f"{line} {word}".strip()
        if line and d.textlength(t, font=f) > width:
            lines.append(line)
            line = word
        else:
            line = t
    return lines + [line]


def one_line(d, xy, s, size, fill, weight, width, anchor="la"):
    """One line of text, made smaller if it is too wide."""
    while d.textlength(s, font=font(size, weight)) > width and size > 24:
        size -= 1
    d.text(xy, s, font=font(size, weight), fill=fill, anchor=anchor)


def logo(im, size, x, y):
    lg = Image.open(ROOT / "assets/images/cmw_logo.png").convert("RGBA").resize((size, size), Image.LANCZOS)
    im.paste(lg, (x, y), lg)


def text(d, y, s, size, fill=WHITE, weight="b", width=900, x=W // 2, anchor="ma", max_lines=None, gap=1.18):
    """Wrapped text from y down; shrinks to fit max_lines. Returns the y below it."""
    while max_lines and size > 30 and len(wrap(d, s, font(size, weight), width)) > max_lines:
        size -= 2
    for line in wrap(d, s, font(size, weight), width):
        d.text((x, y), line, font=font(size, weight), fill=fill, anchor=anchor)
        y += round(size * gap)
    return y


def canvas():
    im = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(im)
    for y in range(H):
        d.line([(0, y), (W, y)], fill=tuple(round(a + (b - a) * y / H) for a, b in zip((30, 60, 114), NAVY2)))
    return im


def footer(im, note=None):
    d = ImageDraw.Draw(im)
    if note:
        text(d, BOTTOM - 116, note, 30, PALE, "s", 1000, max_lines=1)
    logo(im, 62, 230, BOTTOM - 62)
    d.text((308, BOTTOM - 31), SITE, font=font(38, "s"), fill=WHITE, anchor="lm")
    return im


def photo_slide(path, dark):
    """A full-screen photo, darkened behind the words, or the plain navy background when none is named."""
    if not path:
        return canvas()
    im = ImageOps.fit(ImageOps.exif_transpose(Image.open(ROOT / path)).convert("RGB"), (W, H), Image.LANCZOS)
    return Image.blend(im, Image.new("RGB", (W, H), NAVY2), dark)


def frame(im, title, sub):
    """The maps' solid header (title, dates, logo) and footer."""
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, W, HEAD - 1], fill=NAVY)
    d.rectangle([0, HEAD - 8, W, HEAD - 1], fill=AMBER)
    one_line(d, (50, 296), title, 66, WHITE, "b", 830, "ls")
    one_line(d, (50, 316), sub, 33, WHITE, "s", 830)
    logo(im, 124, W - 124 - 46, 234)
    d.rectangle([0, FOOT, W, H], fill=NAVY)
    d.text((50, FOOT + 38), SITE, font=font(36, "s"), fill=WHITE, anchor="lm")
    d.text((W - 50, FOOT + 38), "@cascademtnweather", font=font(30, "r"), fill=PALE, anchor="rm")
    return im


# ---------------------------------------------------------------- maps

def base_map(title, sub):
    im = Image.new("RGB", (W, H), NAVY)
    im.paste(Image.open(DATA / "basemap.png").convert("RGB"), (0, MAP_Y))
    return frame(im, title, sub)


def place(lat, lon):
    return ((lon - BOX[0]) / (BOX[2] - BOX[0]) * W, MAP_Y + (BOX[3] - lat) / (BOX[3] - BOX[1]) * MAP_H)


def callouts(im, cards):
    """cards: {site: (name strip color, body color, [(text, size, weight, color, y in the body)])}. Lines go under the cards."""
    d = ImageDraw.Draw(im)
    w, h, strip = 256, 132, 42
    for s in cards:
        d.line([place(*ZONES[s][:2]), (ZONES[s][3], ZONES[s][4] + MAP_Y)], fill=INK, width=4)
    for s in cards:
        x, y = place(*ZONES[s][:2])
        d.ellipse([x - 10, y - 10, x + 10, y + 10], fill=WHITE, outline=INK, width=4)
    for s, (top, body, rows) in cards.items():
        x, y = ZONES[s][3] - w // 2, ZONES[s][4] + MAP_Y - h // 2
        d.rectangle([x, y, x + w, y + h], fill=body, outline=INK, width=3)
        d.rectangle([x, y, x + w, y + strip], fill=top, outline=INK, width=3)
        d.text((x + w // 2, y + strip // 2), ZONES[s][2], font=font(27, "s"), fill=WHITE, anchor="mm")
        for t, size, weight, color, dy in rows:
            one_line(d, (x + w // 2, y + strip + dy), t, size, color, weight, w - 14, "mm")


def amount(v):
    n = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", v)]
    return [a for a in AMOUNTS if sum(n) / len(n) >= a[0]][-1]


def amount_key(im):
    d = ImageDraw.Draw(im)
    x, y = 22, MAP_Y + 880
    d.rectangle([x - 8, y - 48, x + 132, y + len(AMOUNTS) * 38 + 6], fill=WHITE, outline=INK, width=2)
    d.text((x, y - 25), "Inches", font=font(27, "s"), fill=INK, anchor="lm")
    for k, (_, label, fill, _) in enumerate(reversed(AMOUNTS)):
        d.rectangle([x, y + k * 38, x + 40, y + k * 38 + 34], fill=fill, outline=INK)
        d.text((x + 50, y + k * 38 + 17), label, font=font(25, "s"), fill=INK, anchor="lm")


def weekend(post):
    a, b = post + timedelta(days=1), post + timedelta(days=3)
    return f"{a:%b} {a.day}–{b.day}" if a.month == b.month else f"{a:%b} {a.day} – {b:%b} {b.day}"


def issued(post):
    return f"Issued {post:%a %b} {post.day}"


def snow_map(post):
    f = ROOT / f"assets/images/{post:%Y%m%d}_fx/ours.json"
    if not f.exists():
        sys.exit(f"No {f.relative_to(ROOT)}: run scripts/post_plume.py and fill in your totals first.")
    ours = json.loads(f.read_text(encoding="utf-8"))
    cards = {}
    for s in ZONES:
        v = str(ours.get(s, {}).get("total") or "")
        if re.search(r"\d", v):
            _, _, fill, ink = amount(v)
            cards[s] = (INK, fill, [(re.sub(r"\s*-\s*", "–", v.strip()) + '"', 56, "b", ink, 42)])
    if not cards:
        sys.exit(f"No totals filled in yet in {f.relative_to(ROOT)}.")
    left = [s for s in ZONES if s not in cards]
    if left:
        print("Left off the map (no total in ours.json):", ", ".join(left))
    period = "Thu 4 pm to Mon 4 am" if ours.get("_windows", {}).get("total") else f"weekend of {weekend(post)}"
    im = base_map("Weekend Snow Forecast", f"New snow, {period}  |  {issued(post)}")
    callouts(im, cards)
    amount_key(im)
    return im


def recap_map(post):
    """Each zone says whether our forecast was too high, too low or just right (the evaluation page's hit rule)."""
    ev = json.loads((ROOT / "assets/data/evaluation.json").read_text(encoding="utf-8"))
    i = next((i for i, w in enumerate(ev["weekends"]) if w.get("thursday") == post.isoformat()), None)
    if i is None:
        sys.exit("That weekend is not scored yet (it runs Monday about 10 am; or use /run-evaluation).")
    colors = {"Just right": GREEN, "Too high": RUST, "Too low": BLUE}
    cards, count = {}, dict.fromkeys(colors, 0)
    for r in ev["records"]:
        obs = r.get("obs_ours") or r.get("obs")
        if r["w"] != i or r["a"] not in ZONES or not r.get("ours") or not obs:
            continue
        (lo, hi), mid = r["ours"], obs[1]
        fell = int(mid + .5)
        slack = max(1.0, .1 * mid)                     # scripts/score_forecast.py counts this much either side as a hit
        word = "Too high" if mid < lo - slack else "Too low" if mid > hi + slack else "Just right"
        count[word] += 1
        cards[r["a"]] = (colors[word], WHITE, [(word, 42, "b", colors[word], 27),
                                               (f'said {lo:g}–{hi:g}", got {fell}"', 26, "s", INK, 67)])
    if not cards:
        sys.exit("No scored forecasts of ours for that weekend.")
    im = base_map("How Did Our Forecast Do?", f"{weekend(post)}  |  Our snow forecast vs. what fell")
    callouts(im, cards)
    d = ImageDraw.Draw(im)
    d.rectangle([0, FOOT - 112, W, FOOT], fill=WHITE)
    for x, word in zip((50, 400, 740), colors):
        d.rectangle([x, FOOT - 98, x + 34, FOOT - 64], fill=colors[word])
        d.text((x + 48, FOOT - 82), f"{word}: {count[word]} of {len(cards)}", font=font(34), fill=INK, anchor="lm")
    one_line(d, (50, FOOT - 30), "Too high: less snow fell than we forecast. Just right: within 1 inch or 10%. SNOTEL estimates.", 28, MUTED, "s", 980, "lm")
    print(", ".join(f"{k.lower()} {v}" for k, v in count.items()))
    return im


# ---------------------------------------------------------------- word and figure slides

def pick_newest(c):
    """`photo: newest` uses the newest picture or clip in data/instagram/photos/, by when it arrived on this computer."""
    if c.get("photo") != "newest":
        return
    arrived = lambda f: max(f.stat().st_mtime, f.stat().st_ctime)
    files = [f for f in (DATA / "photos").glob("*") if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".heic", ".mov", ".mp4")]
    if not files:
        sys.exit("No photo or clip in data/instagram/photos/. Add one, or leave `photo:` empty.")
    f = max(files, key=arrived)
    if f.suffix.lower() == ".heic":
        sys.exit(f"{f.name} is HEIC, which this script cannot read. On the iPhone: Settings > Camera > Formats > Most Compatible.")
    days = (time.time() - arrived(f)) / 86400
    print(f"Background: {f.name}" + (f"  ! added {days:.0f} days ago; is there a newer one?" if days > 6 else ""))
    is_clip = f.suffix.lower() in (".mov", ".mp4")
    c["photo"], c["video"] = (None, f) if is_clip else (f, None)


def backdrop(c, dark):
    """The first and last slides' background. For a video it is a see-through navy tint, laid over the clip in save()."""
    if c.get("video"):
        return Image.new("RGBA", (W, H), NAVY2 + (round(255 * dark),))
    return photo_slide(c.get("photo"), dark)


def hook_slide(post, c):
    im = backdrop(c, .42)
    d = ImageDraw.Draw(im)
    logo(im, 250, (W - 250) // 2, 310)
    y = text(d, 630, c["hook"], 104, max_lines=4, width=940, gap=1.12)
    y = text(d, y + 30, weekend(post), 64, AMBER)
    if c.get("hook_sub"):
        text(d, y + 26, c["hook_sub"], 52, WHITE, "s", 880, max_lines=3)
    return footer(im)


def panel(im, y, label, color, body):
    d = ImageDraw.Draw(im)
    size = 58
    while len(wrap(d, body, font(size, "s"), 850)) > 5 and size > 36:
        size -= 2
    lines, step = wrap(d, body, font(size, "s"), 850), round(size * 1.22)
    h = 116 + len(lines) * step + 30
    d.rounded_rectangle([70, y, W - 70, y + h], 28, fill=WHITE)
    d.rounded_rectangle([70, y, W - 70, y + 88], 28, fill=color)
    d.rectangle([70, y + 50, W - 70, y + 88], fill=color)
    d.text((110, y + 44), label, font=font(46), fill=WHITE, anchor="lm")
    for k, line in enumerate(lines):
        d.text((110, y + 108 + k * step), line, font=font(size, "s"), fill=INK, anchor="la")
    return y + h


def where_slide(c):
    im = canvas()
    y = text(ImageDraw.Draw(im), TOP + 20, c.get("where_title") or "Where to go", 84, max_lines=1) + 40
    y = panel(im, y, "Best bet", GREEN, c["best"]) + 45
    if panel(im, y, "Watch out", RED, c["watch"]) > BOTTOM - 130:
        print("  ! 'best' and 'watch' are too long for one slide; shorten them.")
    return footer(im, "Check NWAC.us for the avalanche forecast before you go")


def figure_slide(post, fig):
    path = ROOT / f"assets/images/{post:%Y%m%d}_fx" / fig["file"]
    if not path.exists():
        sys.exit(f"Figure not found: {path.relative_to(ROOT)}")
    src = Image.open(path)
    if getattr(src, "n_frames", 1) > 1:
        src.seek(fig.get("frame", 0))
    src = src.convert("RGB")
    if fig.get("crop"):                                # fractions: left, top, right, bottom
        a, b, c, e = fig["crop"]
        src = src.crop((round(a * src.width), round(b * src.height), round(c * src.width), round(e * src.height)))
    im = canvas()
    d = ImageDraw.Draw(im)
    y = text(d, TOP + 10, fig["title"], 76, max_lines=2, width=980) + 40
    k = min((W - 40) / src.width, (BOTTOM - 130 - y - 260) / src.height)
    if k > 2:
        print(f"  ! {fig['file']} is small and will look soft ({src.width} px wide after cropping).")
    src = src.resize((round(src.width * k), round(src.height * k)), Image.LANCZOS)
    x = (W - src.width) // 2
    d.rectangle([x - 6, y - 6, x + src.width + 5, y + src.height + 5], fill=WHITE)
    im.paste(src, (x, y))
    if text(d, y + src.height + 40, fig["say"], 56, WHITE, "s", 960, max_lines=4) > BOTTOM - 120:
        print("  ! 'say' is too long; shorten it.")
    return footer(im, fig.get("credit"))


def closing_slide(c):
    im = backdrop(c, .5)
    d = ImageDraw.Draw(im)
    logo(im, 300, (W - 300) // 2, 320)
    y = text(d, 680, "Full forecast at the link in bio", 82, max_lines=2, width=860)
    y = text(d, y + 50, "Follow for the WA ski forecast every Thursday", 60, AMBER, "b", 860, max_lines=2)
    text(d, y + 50, "Send this to your ski partner", 60, WHITE, "s", 860, max_lines=2)
    return footer(im)


def alert_slide(a):
    im = photo_slide(a.get("photo"), .6)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([70, TOP + 10, W - 70, TOP + 110], 24, fill=AMBER)
    d.text((W // 2, TOP + 60), a.get("label") or "Mountain weather alert", font=font(54), fill=INK, anchor="mm")
    y = text(d, TOP + 150, a["title"], 100, max_lines=3, width=960, gap=1.1) + 40
    for key in ("When", "Where", "What", "Confidence"):
        if a.get(key.lower()):
            d.text((80, y), key, font=font(38), fill=AMBER, anchor="la")
            y = text(d, y + 48, a[key.lower()], 50, WHITE, "s", 920, x=80, anchor="la", max_lines=3) + 24
    if y > BOTTOM - 220:
        print("  ! The alert text is long; shorten it so the link sticker fits.")
    return footer(im)                                  # the gap above the footer is for the link sticker


# ---------------------------------------------------------------- main

def find_ffmpeg():
    envs = Path(sys.base_prefix) / "envs"
    found = shutil.which("ffmpeg") or next(iter(sorted(envs.glob("*/Library/bin/ffmpeg.exe")) + sorted(envs.glob("*/bin/ffmpeg"))), None)
    return str(found) if found else sys.exit("`video:` needs ffmpeg, and none was found. Use `photo:` instead.")


def over_video(im, clip, start, secs, out):
    """The words in `im` over `secs` seconds of the clip, cropped to fill the slide. Silent; a short clip repeats."""
    clip = ROOT / clip
    if not clip.exists():
        sys.exit(f"Video not found: {clip}")
    with tempfile.TemporaryDirectory() as tmp:
        words = Path(tmp) / "words.png"
        im.save(words)
        fit = f"[0:v]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1,fps=30[v];[v][1:v]overlay,format=yuv420p"
        r = subprocess.run([find_ffmpeg(), "-y", "-v", "error", "-stream_loop", "-1", "-ss", str(start), "-i", str(clip), "-i", str(words),
                            "-filter_complex", fit, "-t", str(secs), "-an", "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
                            "-movflags", "+faststart", str(out)], capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"ffmpeg could not use {clip.name}: {r.stderr.strip()[-400:]}")


def save(slides, out, video=None, start=0):
    out.mkdir(parents=True, exist_ok=True)
    for old in [*out.glob("[0-9][0-9]_*.png"), *out.glob("[0-9][0-9]_*.mp4")]:    # only this script's own numbered slides
        old.unlink()
    for n, (name, secs, im) in enumerate(slides, 1):
        f = out / f"{n:02d}_{name}_{secs:g}s"
        if im.mode == "RGBA":                          # words for the clip; the closing carries on where the hook stopped
            over_video(im, video, start, secs, f"{f}.mp4")
            start += secs
        else:
            im.save(f"{f}.png")
    print(f"{len(slides)} slide(s) in {out.relative_to(ROOT)}, {sum(s for _, s, _ in slides):g} s in all (time on screen ends each name)")


def load(path):
    if not path.exists():
        sys.exit(f"No {path}: copy the template in data/instagram/ and fill it in from the post.")
    raw = path.read_text(encoding="utf-8")
    if "[UPDATE" in raw:
        sys.exit(f"{path.name} still has [UPDATE markers.")
    return yaml.safe_load(raw)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("date", nargs="?", type=date.fromisoformat, help="the post's date (Thursday), YYYY-MM-DD")
    p.add_argument("--recap", action="store_true", help="the too high / too low / just right map")
    p.add_argument("--alert", type=Path, help="a storm alert .yml")
    a = p.parse_args()
    if a.alert:
        return save([("alert", 7, alert_slide(load(a.alert)))], DATA / "out" / a.alert.stem)
    if not a.date:
        p.error("give the post's date, or --alert")
    out = DATA / "out" / a.date.isoformat()
    if a.recap:
        return save([("recap", 7, recap_map(a.date))], out / "recap")
    c = load(DATA / f"{a.date}.yml")
    pick_newest(c)
    slides = [("hook", 2.5, hook_slide(a.date, c)), ("snow-map", 7, snow_map(a.date)), ("where-to-go", 6, where_slide(c))]
    slides += [("figure", 4.5, figure_slide(a.date, f)) for f in c.get("figures") or []]
    slides.append(("closing", 3, closing_slide(c)))
    save(slides, out, c.get("video"), c.get("video_start") or 0)
    (out / "caption.txt").write_text(c["caption"].strip() + "\n", encoding="utf-8")
    (out / "script.txt").write_text(c["script"].strip() + "\n", encoding="utf-8")
    words = len(c["script"].split())
    print(f"Voice-over: {words} words, about {round(words / 2.6)} s at a normal pace.")


if __name__ == "__main__":
    main()
