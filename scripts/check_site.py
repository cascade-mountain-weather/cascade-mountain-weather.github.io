"""One command that checks the site: Jekyll build, internal links, and phone + desktop renders.

    python scripts/check_site.py --baseline   save the current look (do this before a UI change)
    python scripts/check_site.py              build, check, and compare with the saved look
    python scripts/check_site.py --quick      build, links and post weight only (no browser)
    python scripts/check_site.py --only home,post   just those pages (names in PAGES below)

Exit code 1 means a FAIL line. "changed" lines are not failures: open the two images and decide.
Everything is written to <temp>/cmw-check, never to the repo. Data and the clock are frozen when the baseline is
saved, so hourly bot updates do not show up as differences. Outside hosts are blocked except the script CDNs, so map
tiles, model images and the satellite loop are blank in the screenshots on purpose.

Needs: Jekyll, and Python with playwright, pillow and beautifulsoup4 (uses the installed Chrome).
"""
import argparse
import asyncio
import functools
import hashlib
import http.server
import io
import json
import mimetypes
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
WORK = Path(tempfile.gettempdir()) / "cmw-check"
SITE, BASE, NOW, DATA, IMG = (WORK / d for d in ("site", "baseline", "current", "data", "img"))
CDNS = ("cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com", "cdn.plot.ly")
VIEWS = {"phone": (390, 844), "desktop": (1280, 900)}
PAGES = {
    "home": "index.html", "post": None, "post-old": "posts/2026-04-16-weekend-forecast.html",
    "archive": "posts/archive.html", "areas": "areas.html", "stevens": "tools/stevens-pass.html",
    "map": "tools/conditions-map.html", "precip": "tools/model-tools-precipitation.html",
    "synoptic": "tools/model-tools-synoptic.html", "freezing": "tools/model-tools-freezing-level.html",
    "satellite": "tools/satellite-loop.html", "radiosonde": "tools/radiosonde.html",
    "evaluation": "evaluation.html", "lowland": "tools/model-tools-lowland-snow.html",
    "outlooks": "outlooks/index.html", "subseasonal": "outlooks/subseasonal.html", "seasonal": "outlooks/seasonal.html",
    "teleconnections": "outlooks/teleconnections.html", "tea-leaves": "outlooks/tea-leaves.html",
    "ski-model": "in-house/ski-model.html", "powder-stash": "in-house/powder-stash.html",
    "corn-model": "in-house/corn-model.html", "model-tools": "model-tools.html", "about": "about.html",
    "dgz": "dendritic-growth-zone.html", "merch": "merch.html", "sitemap": "sitemap-page.html",
}
MEASURE = """() => {
  const w = innerWidth, vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const text = [...document.querySelectorAll('body *')].filter(e => vis(e) && !e.closest('svg,.leaflet-container') &&
      [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()));
  const nums = s => (s.match(/[\\d.]+/g) || [0, 0, 0, 0]).map(Number);
  const lum = c => { const a = c.slice(0, 3).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * a[0] + .7152 * a[1] + .0722 * a[2]; };
  const low = {};
  for (const e of text) {
    let b = e, bg = null, op = 1;
    for (let p = e; p && p.nodeType === 1; p = p.parentElement) op *= +getComputedStyle(p).opacity;
    if (op < 1 || e.closest(':disabled')) continue;
    while (b && b.nodeType === 1) { const s = getComputedStyle(b), c = nums(s.backgroundColor);
      if (s.backgroundImage !== 'none') break;
      if (c.length < 4 || c[3] === 1) { bg = c; break; } if (c[3] > 0) break; b = b.parentElement; }
    if (!bg) continue;
    const s = getComputedStyle(e), a = lum(nums(s.color)), z = lum(bg), px = parseFloat(s.fontSize);
    const r = (Math.max(a, z) + .05) / (Math.min(a, z) + .05);
    if (r < (px >= 24 || (px >= 18.66 && +s.fontWeight >= 700) ? 3 : 4.5)) {
      const k = e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '');
      low[k] = Math.min(low[k] || 99, +r.toFixed(2)); }
  }
  const small = {};
  for (const e of text) { const px = parseFloat(getComputedStyle(e).fontSize);
    if (px < 12) { const k = e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '');
      small[k] = (small[k] || 0) + 1; } }
  return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, low, small };
}"""


def build():
    """Build without assets/images (hundreds of MB to copy); the server and link check read those from the repo."""
    cfg = (ROOT / "_config.yml").read_text(encoding="utf-8")
    cfg = cfg.replace("\nexclude:\n", "\nexclude:\n  - assets/images\n", 1)
    WORK.mkdir(exist_ok=True)
    (WORK / "config.yml").write_text(cfg, encoding="utf-8")
    r = subprocess.run([shutil.which("jekyll") or "jekyll", "build", "--config", str(WORK / "config.yml"), "-s", str(ROOT), "-d", str(SITE)],
                       cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = r.stdout + r.stderr
    bad = [ln.strip() for ln in out.splitlines() if re.search(r"Liquid (Warning|Exception)|Error:|does not exist", ln)]
    if r.returncode:
        bad = bad or out.strip().splitlines()[-5:]
    return bad


@functools.lru_cache(None)
def listing(d):
    return {p.name for p in d.iterdir()} if d.is_dir() else set()


def find(path):
    """The file a site path points at, matching case (GitHub Pages is case-sensitive, Windows is not)."""
    parts = [p for p in unquote(path).split("/") if p]
    roots = [SITE] + ([ROOT] if parts[:2] == ["assets", "images"] else [])
    for root in roots:
        cur = root
        for p in parts:
            if p not in listing(cur):
                break
            cur = cur / p
        else:
            if cur.is_dir():
                cur = cur / "index.html"
            if cur.is_file():
                return cur
        if parts and not Path(parts[-1]).suffix and (root.joinpath(*parts).with_suffix(".html")).is_file():
            return root.joinpath(*parts).with_suffix(".html")
    return None


def links():
    from bs4 import BeautifulSoup
    fails, notes, ids, pages = [], [], {}, {}
    for f in SITE.rglob("*.html"):
        s = BeautifulSoup(f.read_text(encoding="utf-8", errors="replace"), "html.parser")
        pages[f] = s
        ids[f] = {e.get("id") for e in s.find_all(id=True)} | {e.get("name") for e in s.find_all("a", attrs={"name": True})}
    for f, s in pages.items():
        here = f.relative_to(SITE).as_posix()
        refs = {(e.get(a) or "").strip() for t, a in (("a", "href"), ("img", "src"), ("script", "src"), ("link", "href"))
                for e in s.find_all(t)}
        for ref in refs:
            u = urlsplit(ref.replace("https://www.cascademountainweather.com", "", 1) or "/")
            if not ref or u.scheme or u.netloc:
                continue
            if u.path:
                path = u.path if u.path.startswith("/") else (Path("/" + here).parent / u.path).as_posix()
                parts = []
                for p in path.split("/"):
                    if p == "..":
                        parts = parts[:-1]
                    elif p not in ("", "."):
                        parts.append(p)
                target = find("/".join(parts))
                if target is None:
                    fails.append(f"{here}: broken link {ref}")
                    continue
            else:
                target = f
            frag = unquote(u.fragment)
            if frag and "=" not in frag and target in ids and frag not in ids[target] and frag != "top":
                notes.append(f"{here}: no element with id #{frag} (fine if a script adds it)")
        for tag in s.find_all("img"):
            if tag.get("alt") is None:
                fails.append(f"{here}: image without alt {tag.get('src')}")
        for x in s.find_all("script", type="application/ld+json"):
            try:
                json.loads(x.string or "")
            except ValueError as e:
                fails.append(f"{here}: invalid JSON-LD ({e})")
    latest = max(SITE.glob("posts/20*.html"), key=lambda p: p.name)
    blank = [i.get("src") for i in pages[latest].select(".post-content img") if not (i.get("alt") or "").strip()]
    if blank:
        fails.append(f"{latest.name}: {len(blank)} figures with blank alt text, e.g. {blank[0]}")
    return fails, notes


MAX_POST_MB = 1.0   # images a post may load before the reader scrolls


def weights():
    """Posts whose up-front images (not loading="lazy") are too heavy for a phone. web_figures.py fixes them."""
    from bs4 import BeautifulSoup
    heavy = []
    for f in sorted((SITE / "posts").glob("20*.html")):
        art = BeautifulSoup(f.read_text(encoding="utf-8"), "html.parser").select_one("article.post")
        srcs = {i["src"] for i in art.select("img[src]") if i.get("loading") != "lazy"} if art else ()
        files = [p for p in (ROOT / "assets/images" / unquote(s.split("assets/images/")[1].split("?")[0]) for s in srcs if "assets/images/" in s) if p.is_file()]
        mb = sum(p.stat().st_size for p in files) / 1e6
        if mb > MAX_POST_MB:
            src = f"{f.stem}.md" if (ROOT / "_posts" / f"{f.stem}.md").exists() else f.name
            heavy.append(f"{f.name}: {mb:.1f} MB of images load up front (limit {MAX_POST_MB:.0f}); run python scripts/web_figures.py _posts/{src}")
    return heavy


def shrink(f, out):
    """A GIF becomes its first frame, so animations do not count as differences, and an image over 1600 px wide is shrunk."""
    from PIL import Image, ImageOps
    im = Image.open(f)
    if f.suffix.lower() != ".gif" and im.width <= 1600:
        shutil.copyfile(f, out)
        return
    im = ImageOps.exif_transpose(im)
    im = im.convert("RGBA" if "A" in im.mode or "transparency" in im.info else "RGB")
    if im.width > 1600:
        im = im.resize((1600, round(im.height * 1600 / im.width)))
    im.save(out, "PNG", compress_level=1)


def prepare():
    """Shrunken copies of the figures on the checked pages, made once and kept: decoding the originals took most of the run."""
    IMG.mkdir(exist_ok=True)
    latest = max(SITE.glob("posts/20*.html"), key=lambda p: p.name).relative_to(SITE).as_posix()
    todo = {}
    for rel in PAGES.values():
        for ref in re.findall(r'(?:src|data-full)="([^"]*assets/images/[^"]+)"', (SITE / (rel or latest)).read_text(encoding="utf-8")):
            f = find("assets/images/" + unquote(ref.split("assets/images/", 1)[1].split("?")[0]))
            if f and f.stat().st_size > 60_000 and not shrunk(f).exists():
                todo[f] = shrunk(f)
    with ProcessPoolExecutor(6) as pool:
        list(pool.map(shrink, todo.keys(), todo.values()))


def shrunk(f):
    st = f.stat()
    return IMG / f"{hashlib.md5(f'{f}{st.st_mtime_ns}{st.st_size}'.encode()).hexdigest()}{f.suffix.lower()}"


@functools.lru_cache(None)
def load(f):
    kind = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
    if kind.startswith("image/") and "svg" not in kind:
        if f.suffix.lower() == ".gif" and not shrunk(f).exists():
            shrink(f, shrunk(f))
        if shrunk(f).exists():
            f = shrunk(f)
            kind = "image/png"   # browsers go by the bytes, so a plain copy is fine under this type too
    return f.read_bytes(), kind


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        frozen = DATA / Path(path).name
        f = frozen if path.startswith("/assets/data/") and path.count("/") == 3 and frozen.is_file() else find(path)
        if f is None:
            self.send_error(404)
            return
        body, kind = load(f)
        try:
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256   # the default of 5 refuses connections when several pages load at once


async def render(names, latest, out, clock):
    from playwright.async_api import async_playwright
    server = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    host = f"http://127.0.0.1:{server.server_port}/"
    out.mkdir(parents=True, exist_ok=True)
    results, gate = {}, asyncio.Semaphore(8)

    async def one(browser, name, view):
        async with gate:
            w, h = VIEWS[view]
            ctx = await browser.new_context(viewport={"width": w, "height": h}, has_touch=view == "phone",
                                            reduced_motion="reduce", service_workers="block", timezone_id="America/Los_Angeles")
            page = await ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e).splitlines()[0]))
            await page.clock.set_fixed_time(clock / 1000)   # playwright for Python takes seconds; clock.txt is in ms
            rel = PAGES[name] or latest.relative_to(SITE).as_posix()
            try:
                await page.goto(host + rel, wait_until="load", timeout=45000)
                await page.wait_for_timeout(1500)
                # a model viewer tries older runs before it gives up on a blocked image: wait for it to finish
                await page.wait_for_function("""() => { const v = document.querySelector('#viewer'); return !v || /not available right now/.test(v.textContent) ||
                    (v.querySelector('.mv-loading') && v.querySelector('.mv-loading').hidden); }""", timeout=20000)
                await page.wait_for_timeout(200)
                # lazy images are loaded too, so adding loading="lazy" is not seen as a visual change
                await page.evaluate("""() => Promise.race([Promise.all([...document.images].map(i => { i.loading = 'eager';
                    return i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }); })), new Promise(r => setTimeout(r, 8000))])""")
                await page.wait_for_timeout(300)
                m = await page.evaluate(MEASURE)
                await page.screenshot(path=str(out / f"{name}-{view}.png"), full_page=True, animations="disabled", timeout=45000)
            except Exception as e:
                m = {"overflow": 0, "low": {}, "small": {}}
                errors.append("page did not render: " + str(e).splitlines()[0])
            m["errors"] = errors
            results[f"{name}-{view}"] = m
            await ctx.close()

    async with async_playwright() as p:
        # outside hosts do not resolve, except the script CDNs (done in Chrome: routing every request through Python was slow)
        rules = "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, " + ", ".join(f"EXCLUDE {h}" for h in CDNS)
        browsers = await asyncio.gather(*(p.chromium.launch(channel="chrome", args=[f"--host-resolver-rules={rules}"]) for _ in range(4)))
        jobs = [(n, v) for n in names for v in VIEWS]
        await asyncio.gather(*(one(browsers[i % 4], n, v) for i, (n, v) in enumerate(jobs)))
        await asyncio.gather(*(b.close() for b in browsers))
    server.shutdown()
    return results


def compare(key):
    from PIL import Image, ImageChops
    a, b = BASE / f"{key}.png", NOW / f"{key}.png"
    if not (a.exists() and b.exists()):
        return None
    x, y = Image.open(a).convert("RGB"), Image.open(b).convert("RGB")
    note = "" if x.size == y.size else f", height {x.height} to {y.height}"
    size = (max(x.width, y.width), max(x.height, y.height))
    p, q = Image.new("RGB", size, "white"), Image.new("RGB", size, "white")
    p.paste(x), q.paste(y)
    d = ImageChops.difference(p, q).convert("L").point(lambda v: 255 if v > 12 else 0)
    pct = 100 * d.histogram()[255] / (size[0] * size[1])
    return (pct, note) if pct > 0.02 or note else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--baseline", action="store_true", help="save the current look to compare against later")
    ap.add_argument("--quick", action="store_true", help="build and links only")
    ap.add_argument("--only", default="", help="comma-separated page names")
    ap.add_argument("--details", action="store_true", help="list the low-contrast and small-text elements")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    t0, failed = time.time(), False
    names = [n for n in args.only.split(",") if n] or list(PAGES)
    if set(names) - set(PAGES):
        sys.exit(f"unknown pages: {', '.join(set(names) - set(PAGES))}; choose from {', '.join(PAGES)}")

    bad = build()
    print("FAIL build" if bad else "ok   build")
    for b in bad:
        print("     ", b)
    if bad and not (SITE / "index.html").exists():
        sys.exit(1)
    latest = max(SITE.glob("posts/20*.html"), key=lambda p: p.name)
    pool = ProcessPoolExecutor(1)
    checking = pool.submit(links)   # runs beside the renders
    res = {}
    if not args.quick:
        if args.baseline or not DATA.exists():
            shutil.rmtree(DATA, ignore_errors=True)
            DATA.mkdir(parents=True)
            for f in (ROOT / "assets/data").glob("*.*json"):
                shutil.copy(f, DATA)
            (WORK / "clock.txt").write_text(str(int(time.time() * 1000)))
        clock = int((WORK / "clock.txt").read_text())
        prepare()
        res = asyncio.run(render(names, latest, BASE if args.baseline else NOW, clock))
    fails, notes = checking.result()
    print(f"{'FAIL' if fails else 'ok  '} links, alt text and structured data ({len(fails)} problems, {len(notes)} notes)")
    for x in fails[:40]:
        print("     ", x)
    if args.details:
        for x in notes[:40]:
            print("      note:", x)
    heavy = weights()
    print(f"{'FAIL' if heavy else 'ok  '} post weight ({len(heavy)} posts over {MAX_POST_MB:.0f} MB up front)")
    for x in heavy:
        print("     ", x)
    failed = bool(bad or fails or heavy)

    if not args.quick:
        broken = {k: m for k, m in res.items() if m["errors"] or m["overflow"] > 0}
        print(f"{'FAIL' if broken else 'ok  '} render, {len(res)} views")
        for k, m in sorted(broken.items()):
            for e in m["errors"]:
                print(f"      {k}: script error: {e}")
            if m["overflow"] > 0:
                print(f"      {k}: page is {m['overflow']} px wider than the screen")
        failed = failed or bool(broken)
        lows, smalls = {}, {}
        for m in res.values():
            for k, v in m["low"].items():
                lows[k] = min(v, lows.get(k, 99))
            for k, v in m["small"].items():
                smalls[k] = max(v, smalls.get(k, 0))
        print(f"info {len(lows)} kinds of low-contrast text, {len(smalls)} kinds of text under 12 px (--details lists them)")
        if args.details:
            print("      low contrast:", ", ".join(f"{k} {v}" for k, v in sorted(lows.items(), key=lambda t: t[1])))
            print("      small text:", ", ".join(f"{k} x{v}" for k, v in sorted(smalls.items(), key=lambda t: -t[1])))
        if args.baseline:
            print(f"baseline saved in {BASE}")
        else:
            with ProcessPoolExecutor(6) as p6:
                diffs = dict(zip(sorted(res), p6.map(compare, sorted(res))))
            changed = {k: d for k, d in diffs.items() if d}
            print(f"info {len(changed)} of {len(res)} views changed from the baseline ({BASE} and {NOW})")
            for k, (pct, note) in changed.items():
                print(f"      changed {k}: {pct:.2f}% of pixels{note}")
    print(f"{'FAILED' if failed else 'PASSED'} in {time.time() - t0:.0f} s")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
