"""Make web-sized copies of a post's figures and point the post at them. The originals are never changed.

    python scripts/web_figures.py _posts/2026-12-24-weekend-forecast.html

For each PNG or JPEG in the post, and the lead image in its front matter, this writes a WebP at most 1600 px wide to a
web/ folder beside the original and uses it when it is at least 30% smaller. The original stays linked as `data-full`,
which the click-to-enlarge view opens. Figures also get their size and loading="lazy", so the page does not jump as they
load. GIFs are left alone. Safe to run again after adding or replacing figures.
"""
import re
import sys
from pathlib import Path
from urllib.parse import quote, unquote

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
MAX_W, QUALITY = 1600, 85


def web_copy(src):
    """Path of the web copy for an original, or None when the original is already small enough."""
    out = src.parent / "web" / (src.stem + ".webp")
    if not out.exists() or out.stat().st_mtime < src.stat().st_mtime:
        im = ImageOps.exif_transpose(Image.open(src))
        im = im.convert("RGBA" if "A" in im.mode or "transparency" in im.info else "RGB")
        if im.width > MAX_W:
            im = im.resize((MAX_W, round(im.height * MAX_W / im.width)), Image.LANCZOS)
        out.parent.mkdir(exist_ok=True)
        im.save(out, "WEBP", quality=QUALITY, method=6)
    if out.stat().st_size > 0.7 * src.stat().st_size:
        out.unlink()
        return None
    return out


def main():
    post = Path(sys.argv[1])
    text = post.read_bytes().decode("utf-8")
    before = after = 0

    def attr(tag, name):
        m = re.search(rf'\s{name}="([^"]*)"', tag)
        return m.group(1) if m else None

    def fix(m):
        nonlocal before, after
        tag = m.group(0)
        ref = attr(tag, "data-full") or attr(tag, "src")
        if not ref or not ref.startswith("../assets/images/"):
            return tag
        src = ROOT / unquote(ref[3:])
        if not src.is_file():
            print("missing:", ref)
            return tag
        shown = src
        if src.suffix.lower() in (".png", ".jpg", ".jpeg"):
            shown = web_copy(src) or src
        before += src.stat().st_size
        after += shown.stat().st_size
        tag = re.sub(r'\s(data-full|width|height|loading)="[^"]*"', "", tag)
        url = "../" + quote(shown.relative_to(ROOT).as_posix())
        w, h = ImageOps.exif_transpose(Image.open(shown)).size
        extra = f' src="{url}"' + (f' data-full="{ref}"' if shown != src else "") + f' width="{w}" height="{h}" loading="lazy"'
        return re.sub(r'\ssrc="[^"]*"', lambda _: extra, tag, count=1)

    head, front, body = text.split("---", 2)
    body = re.sub(r"<img\b[^>]*>", fix, body)
    lead = re.search(r'^thumbnail: "([^"]+)"', front, re.M)
    front = re.sub(r"^thumbnail_(web|size):.*\r?\n", "", front, flags=re.M)
    path = ROOT / lead.group(1).lstrip("./") if lead else None
    # an animated GIF lead is used from web/ only if someone has made a smaller animated copy there
    if lead and (path.suffix.lower() in (".png", ".jpg", ".jpeg") or (path.parent / "web" / (path.stem + ".webp")).exists()):
        src = path
        web = web_copy(src)
        if web:
            before += src.stat().st_size
            after += web.stat().st_size
            line = lead.group(0)
            front = front.replace(line, f'{line}\nthumbnail_web: "{web.relative_to(ROOT).as_posix()}"', 1)
        w, h = ImageOps.exif_transpose(Image.open(web or src)).size
        front = front.replace(lead.group(0), f'{lead.group(0)}\nthumbnail_size: [{w}, {h}]', 1)   # so the page keeps its place
    post.write_bytes("---".join((head, front, body)).encode("utf-8"))
    print(f"{post.name}: figures {before / 1e6:.1f} MB, now {after / 1e6:.1f} MB (originals kept)")


if __name__ == "__main__":
    main()
