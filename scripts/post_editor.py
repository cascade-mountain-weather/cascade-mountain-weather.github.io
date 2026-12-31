"""Write the weekly forecast post in the browser: a box per section, drag-in figures, and a live preview.

    python scripts/post_editor.py                 opens the coming Thursday's post (or today's, on a Thursday)
    python scripts/post_editor.py 2026-12-31      a given post date
    python scripts/post_editor.py --no-open       do not open the browser

It runs only on this computer (127.0.0.1) and never commits, pushes or publishes. Ctrl+C stops it. What it writes:
    _posts/DATE-weekend-forecast.md               the post, from posts/TEMPLATE-post.md (`published: false` until Finish)
    data/outlines/YYYYMMDD.txt                    the outline notes shown above each box
    data/newsletters/YYYYMMDD.json                what you type in the newsletter card (scripts/newsletter.py makes the Mailchimp draft)
    assets/images/YYYYMMDD_fx/                    figures you paste, drop or pick, and your totals in ours.json
The files stay plain text, so they can also be edited by hand. If one changes on disk while the page is open, the page
asks before saving over it. The Loop maker link makes GIFs and MP4s from the forecast tools' maps (scripts/figure_tools.py). Only `format: simple` posts can be edited here; older .html posts cannot.
The preview is the real site layout, built by Jekyll (scripts/post_editor/preview.rb) from a temporary copy.
Needs Python with pillow and pyyaml, and Ruby with Jekyll for the preview.
"""
import argparse
import hashlib
import html
import io
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

import yaml

import figure_tools
import newsletter

ROOT = Path(__file__).resolve().parent.parent
HERE = Path(__file__).resolve().parent / "post_editor"
FIELDS = ("title", "subtitle", "summary", "description", "forecast_period", "model_cycles",
          "thumbnail", "thumbnail_alt", "thumbnail_caption")
IMAGE_TYPES = {"PNG": ".png", "JPEG": ".jpg", "GIF": ".gif", "WEBP": ".webp"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
MAX_UPLOAD = 60_000_000
HINT = re.compile(r"\[UPDATE:\s*(.*)\]", re.S)
SECTION = re.compile(r"^## (.+?) \{#([\w-]+)\}[ \t]*$", re.M)
SIZES = ("small", "large", "full")   # how wide a figure is shown; normal has no class (posts/post-style.css)
FIGURE = re.compile(r'<figure class="figure-slot(?: size-(\w+))?">\s*(<img\b[^>]*>)\s*<figcaption>(.*?)</figcaption>\s*</figure>', re.S)
TOKEN = re.compile(r"[ \t]*\[\[fig:\s*(.+?)\s*\]\][ \t]*")
BOX = r'<div class="winners winners-(up|down)" markdown="1">\n(.*?)\n</div>\n'
GRID = re.compile(r'<div class="winners-grid" markdown="1">\n((?:' + BOX.replace("(up|down)", "(?:up|down)").replace("(.*?)", ".*?") + r")+)</div>\n*", re.S)
BOX_HEADS = {"up": "### 🏆 Winners", "down": "### 🥀 Losers"}


class Problem(Exception):
    """Something to tell the person at the page."""
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- where things are

def post_path(day):
    return ROOT / "_posts" / f"{day}-weekend-forecast.md"


def fx_dir(day):
    return ROOT / "assets" / "images" / f"{day.replace('-', '')}_fx"


def outline_path(day):
    return ROOT / "data" / "outlines" / f"{day.replace('-', '')}.txt"


def letter_path(day):
    return ROOT / "data" / "newsletters" / f"{day.replace('-', '')}.json"


def friday(day):
    d = date.fromisoformat(day)
    return d + timedelta(days=(4 - d.weekday()) % 7 or 7)


def period(day):
    a = friday(day)
    b = a + timedelta(days=2)
    if a.month == b.month:
        return f"{a.day}-{b.day} {b:%B %Y}"
    return f"{a.day} {a:%B}{'' if a.year == b.year else f' {a.year}'} - {b.day} {b:%B %Y}"


def read(path):
    return path.read_bytes().decode("utf-8-sig").replace("\r\n", "\n") if path.exists() else ""


def write(path, text):
    """Replace a file in one step, and only when the text differs."""
    if read(path) == text and path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(text.encode("utf-8"))
    os.replace(tmp, path)


def revision(day):
    """Changes whenever the post, the outline or the totals change on disk."""
    return hashlib.sha1("\0".join(read(p) for p in (post_path(day), outline_path(day), fx_dir(day) / "ours.json", letter_path(day))).encode()).hexdigest()


# ---------------------------------------------------------------- the post file

def split_post(text):
    m = re.match(r"---\n(.*?\n)---\n", text, re.S)
    if not m:
        raise Problem("The post has no front matter (the part between the --- lines).")
    return m.group(1), text[m.end():]


def front_values(front):
    try:
        return yaml.safe_load(front) or {}
    except yaml.YAMLError as e:
        raise Problem(f"The front matter cannot be read: {e}")


def set_front(front, key, value):
    """Set, add or (None) remove one front matter line. Every other line is kept as it is."""
    line = None if value is None else f"{key}: {json.dumps(value, ensure_ascii=False)}\n"
    old = re.compile(rf"^{key}:.*\n(?:[ \t]+.*\n)*", re.M)
    if old.search(front):
        return old.sub(lambda _: line or "", front, count=1)
    return front + (line or "")


def img_attr(tag, name):
    m = re.search(rf'\s{name}="([^"]*)"', tag)
    return html.unescape(m.group(1)) if m else ""


def img_file(tag, day):
    """The figure's file name when it is in this post's folder, else None."""
    ref = unquote(img_attr(tag, "data-full") or img_attr(tag, "src"))
    head = f"../assets/images/{fx_dir(day).name}/"
    name = ref[len(head):]
    return name if ref.startswith(head) and "/" not in name else None


def hint_of(text):
    m = HINT.fullmatch(text.strip())
    return m.group(1) if m else None


def items_in(block):
    """A winners or losers list as one plain line per item."""
    items = []
    for line in block.splitlines():
        if line.startswith("- "):
            items.append(re.sub(r"^\*\*(.+?)\*\*: ", r"\1: ", line[2:].strip()))
        elif line.strip() and items:
            items[-1] += " " + line.strip()
    return "\n".join(items)


def items_out(text):
    lines = [re.sub(r"^[-*]\s+", "", ln.strip()) for ln in text.splitlines() if ln.strip()]
    return "\n".join("- " + re.sub(r"^([^*:\[]{2,40}): (?=\S)", r"**\1**: ", ln) for ln in lines)


def parse_sections(body, day):
    out, heads = [], list(SECTION.finditer(body))
    for m, nxt in zip(heads, heads[1:] + [None]):
        text = body[m.end():nxt.start() if nxt else len(body)].strip("\n")
        s = {"id": m.group(2), "heading": m.group(1), "figs": {}}
        grid = GRID.search(text + "\n")
        if s["id"] == "winners":
            s.update(up="", down="", up_head=BOX_HEADS["up"], down_head=BOX_HEADS["down"])
            if grid:
                for side, block in re.findall(BOX, grid.group(1), re.S):
                    s[side] = items_in(block)
                    s[side + "_head"] = block.splitlines()[0]
                text = ((text + "\n")[:grid.start()] + (text + "\n")[grid.end():]).strip("\n")

        def take(f):
            name = img_file(f.group(2), day)
            if not name:
                return f.group(0)
            s["figs"][name] = {"alt": img_attr(f.group(2), "alt"), "caption": html.unescape(f.group(3)).strip(), "size": f.group(1) or ""}
            return f"[[fig: {name}]]"
        s["text"] = FIGURE.sub(take, text).strip()
        out.append(s)
    return out


def render_section(s, day, tags, hints):
    """One section as Markdown. `tags`: the <img> tags already in the post by file, so the web copies stay linked."""
    def figure(m):
        name = m.group(1)
        if not (fx_dir(day) / name).is_file() or "/" in name or "\\" in name:
            return m.group(0)
        fig = (s.get("figs") or {}).get(name, {})
        alt = html.escape(" ".join(fig.get("alt", "").split()))
        caption = html.escape(" ".join(fig.get("caption", "").split()), quote=False)
        tag = tags.get(name) or f'<img class="PlotFormat" src="../assets/images/{fx_dir(day).name}/{quote(name)}" alt="">'
        tag = re.sub(r'\salt="[^"]*"', lambda _: f' alt="{alt}"', tag, count=1)
        size = f' size-{fig["size"]}' if fig.get("size") in SIZES else ""
        return f'\n\n<figure class="figure-slot{size}">{tag}<figcaption>{caption}</figcaption></figure>\n\n'

    hint = hints.get(s["id"], {})
    text = s["text"].replace("\r\n", "\n").strip() or hint.get("text", "")
    text = re.sub(r"\n{3,}", "\n\n", TOKEN.sub(figure, text)).strip()
    parts = [f"## {' '.join(s['heading'].split())} {{#{s['id']}}}"]
    if s["id"] == "winners":
        boxes = ""
        for side in ("up", "down"):
            items = items_out(s.get(side, "")) or (items_out(hint.get("up", "")) if side == "up" else "")
            if items:
                head = s.get(side + "_head") or BOX_HEADS[side]
                boxes += f'<div class="winners winners-{side}" markdown="1">\n{head}\n\n{items}\n\n</div>\n'
        if boxes:
            parts.append(f'<div class="winners-grid" markdown="1">\n{boxes}</div>')
    return "\n\n".join(parts + [text]).rstrip()


def template(day):
    text = read(ROOT / "posts" / "TEMPLATE-post.md")
    front, body = split_post(text)
    return re.sub(r"^#.*\n", "", front, flags=re.M), body, {s["id"]: s for s in parse_sections(body, day)}


def new_post(day):
    if post_path(day).exists():
        raise Problem("That post already exists.")
    if post_path(day).with_suffix(".html").exists():
        raise Problem("There is already an .html post for that date, and this editor only opens .md posts.")
    front, body, _ = template(day)
    front = set_front(front, "forecast_period", period(day))
    (fx_dir(day) / "candidates").mkdir(parents=True, exist_ok=True)
    if not outline_path(day).exists():
        notes = read(ROOT / "data" / "outlines" / "TEMPLATE-outline.txt").replace("YYYYMMDD", day.replace("-", ""))
        notes = re.sub(r"post date:[ ]*weekend:", f"post date: {day}   weekend: {period(day)}", notes, count=1)
        write(outline_path(day), notes)
    write(post_path(day), f"---\n{front}---\n{body}")


# ---------------------------------------------------------------- outline notes and totals

def split_outline(text):
    """[chunk, chunk, ...]: what comes before heading 1, then each numbered heading's text, then LAST."""
    return re.split(r"(?m)^(?=\d+\. |LAST\b)", text)


def load_notes(day, ids):
    chunks = split_outline(read(outline_path(day)))
    if len(chunks) != len(ids) + 2:   # an outline laid out another way: leave it alone
        return {}
    return {i: c.partition("\n")[2].strip("\n") for i, c in zip(ids + ["_last"], chunks[1:])}


def save_notes(day, ids, notes):
    chunks = split_outline(read(outline_path(day)))
    if len(chunks) != len(ids) + 2 or not notes:
        return
    out = [chunks[0]]
    for i, c in zip(ids + ["_last"], chunks[1:]):
        body = notes.get(i, "").replace("\r\n", "\n").strip("\n")
        body = re.sub(r"(?m)^(?=\d+\. |LAST\b)", " ", body)   # a note must not look like a heading
        out.append(c.partition("\n")[0] + "\n" + body + ("\n" if i == "_last" else "\n\n"))
    write(outline_path(day), "".join(out))


def blank(v):
    return "" if str(v).strip() in ("—", "-", "") else str(v)


def ours_data(day):
    """ours.json, or the same empty table scripts/post_plume.py would write if there is no file yet."""
    path = fx_dir(day) / "ours.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8-sig"))
    import post_plume   # slow to import, so only when it is needed
    return post_plume.ours_skeleton(post_plume.our_days(friday(day).isoformat(), 3), post_plume.site_names())


def load_ours(day):
    data = ours_data(day)
    days = [d.get("label", "") for d in (data.get("_windows") or {}).get("days", [])]
    return {"days": days, "sites": [{"name": k, "days": [blank(x) for x in v.get("days", [])], "total": blank(v.get("total", "")),
                                     "precip": blank(v.get("precip", ""))} for k, v in data.items() if not k.startswith("_")]}


def save_ours(day, ours):
    if not ours:
        return
    data = ours_data(day)
    before = json.dumps(data)
    for s in ours["sites"]:
        old = data.get(s["name"])
        if old is None:
            continue
        if "days" in old and len(s["days"]) == len(old["days"]):
            old["days"] = [o if blank(o) == n.strip() else n.strip() or "—" for o, n in zip(old["days"], s["days"])]
        for k in ("total", "precip"):
            if blank(old.get(k, "")) != s[k].strip():
                old[k] = s[k].strip() or "—"
    if json.dumps(data) != before:
        fx_dir(day).mkdir(parents=True, exist_ok=True)
        write(fx_dir(day) / "ours.json", json.dumps(data, indent=1, ensure_ascii=False))


# ---------------------------------------------------------------- newsletter

def load_letter(day):
    saved = json.loads(read(letter_path(day)) or "{}")
    return {k: saved.get(k, "") for k in newsletter.FIELDS}


def save_letter(day, letter):
    if letter is None:
        return
    new = {k: str(letter.get(k, "")).replace("\r\n", "\n") for k in newsletter.FIELDS}
    if new != load_letter(day):
        write(letter_path(day), json.dumps(new, indent=1, ensure_ascii=False) + "\n")


def letter_defaults(day, sections):
    return newsletter.defaults(friday(day), next((s["text"] for s in sections if s["id"] == "winners"), ""))


def email_photo(day, values):
    """A JPG of the lead photo for the email (many mail programs cannot show WebP, and originals are large). None if there is no photo."""
    from PIL import Image, ImageOps
    src = ROOT / str(values.get("thumbnail") or "").lstrip("./")
    if not values.get("thumbnail") or not src.is_file():
        return None
    out = fx_dir(day) / "web" / f"{src.stem}-email.jpg"
    if not out.exists() or out.stat().st_mtime < src.stat().st_mtime:
        im = ImageOps.exif_transpose(Image.open(src)).convert("RGBA")
        im.thumbnail((1200, 1600))
        flat = Image.new("RGB", im.size, "white")
        flat.paste(im, mask=im.getchannel("A"))
        out.parent.mkdir(parents=True, exist_ok=True)
        flat.save(out, "JPEG", quality=85, optimize=True)
    return out.relative_to(ROOT).as_posix()


def letter_html(day, local):
    """The email, with this computer's images for the preview or the live site's for the draft. Also its image address."""
    front, body = split_post(read(post_path(day)))
    values = front_values(front)
    base = "" if local else newsletter.SITE
    photo = email_photo(day, values)
    photo = f"{base}/{quote(photo)}" if photo else ""
    page = newsletter.build(friday(day), f"{newsletter.SITE}/posts/{day}-weekend-forecast.html", str(values.get("summary") or ""), load_letter(day),
                            letter_defaults(day, parse_sections(body, day)), photo, str(values.get("thumbnail_alt") or ""),
                            f"{base}/assets/images/icon-512.png")
    return page, photo


def draft_letter(day, replace):
    """Put the email in Mailchimp as a draft, once everything it points at is on the live site."""
    front, body = split_post(read(post_path(day)))
    page, photo = letter_html(day, local=False)
    if "[UPDATE" in page:
        raise Problem("The summary is not written yet, so no newsletter draft was made.")
    newsletter.read_key()
    if not newsletter.is_live(f"{newsletter.SITE}/posts/{day}-weekend-forecast.html"):
        raise Problem("The post is not on the live site yet. Push it, wait a few minutes, and try again.")
    if photo and not newsletter.is_live(photo):
        raise Problem("The email's photo is not on the live site yet. Push this week's figure folder (web/ included), wait a few minutes, and try again.")
    letter, fallback = load_letter(day), letter_defaults(day, parse_sections(body, day))
    return {"title": newsletter.make_draft(friday(day), letter["subject"].strip() or fallback["subject"], letter["preview"].strip(), page, replace)}


# ---------------------------------------------------------------- load, save, check

def images(day):
    d = fx_dir(day)
    def names(folder):
        return sorted(f.name for f in folder.iterdir() if f.suffix.lower() in IMAGE_EXT) if folder.is_dir() else []
    return {"used": [n for n in names(d) if n not in ("plume_snow.png", "plume_precip.png")], "candidates": names(d / "candidates")}


def load(day):
    if not post_path(day).exists():
        raise Problem("No post for that date yet.", 404)
    front, body = split_post(read(post_path(day)))
    values = front_values(front)
    if values.get("format") != "simple":
        raise Problem("This post is not in the simple format, so the editor cannot open it.")
    t_front, _, t_sections = template(day)
    t_values = front_values(t_front)
    fields, hints = {}, {}
    for k in FIELDS:
        v = str(values.get(k) or "")
        hints[k] = hint_of(str(t_values.get(k) or "")) or ""
        fields[k] = "" if hint_of(v) is not None else v
    prefix = f"assets/images/{fx_dir(day).name}/"
    fields["thumbnail"] = fields["thumbnail"].lstrip("./").removeprefix(prefix)
    sections = parse_sections(body, day)
    for s in sections:
        t = t_sections.get(s["id"], {})
        s["hint"] = hint_of(t.get("text", "")) or ""
        if hint_of(s["text"]) is not None:
            s["text"] = ""
        for side in ("up", "down"):
            if side in s:
                s[side + "_hint"] = hint_of(t.get(side, "")) or ""
                if hint_of(s[side]) is not None:
                    s[side] = ""
    return {"date": day, "folder": fx_dir(day).name, "fields": fields, "hints": hints, "sections": sections,
            "notes": load_notes(day, [s["id"] for s in sections]), "letter": load_letter(day), "letter_hints": letter_defaults(day, sections),
            "ours": load_ours(day), "images": images(day),
            "draft": values.get("published") is False, "rev": revision(day), "checks": checks(day)}


def save(day, model):
    if not post_path(day).exists():
        raise Problem("The post file is gone, so nothing was saved.", 409)
    if model.get("rev") != revision(day):
        raise Problem("The post changed on disk since this page read it.", 409)
    front, body = split_post(read(post_path(day)))
    t_front, _, hints = template(day)
    old, t_values = front_values(front), front_values(t_front)
    fields = {k: " ".join(str(model["fields"].get(k, "")).split()) for k in FIELDS}
    if fields["thumbnail"]:
        fields["thumbnail"] = f"assets/images/{fx_dir(day).name}/{fields['thumbnail']}"
    else:
        fields["thumbnail_alt"] = fields["thumbnail_caption"] = ""
    if fields["thumbnail"] != str(old.get("thumbnail") or "").lstrip("./"):
        front = set_front(set_front(front, "thumbnail_web", None), "thumbnail_size", None)
    for k, v in fields.items():
        if v != str(old.get(k) or ""):
            front = set_front(front, k, v or t_values.get(k))
    ids = [s["id"] for s in parse_sections(body, day)]
    if [s["id"] for s in model["sections"]] != ids:
        raise Problem("The post's sections changed on disk since this page read it.", 409)
    tags = {img_file(t, day): t for t in re.findall(r"<img\b[^>]*>", body)}
    first = SECTION.search(body)
    intro = body[:first.start()].strip("\n") if first else body.strip("\n")
    text = "\n\n".join(([intro] if intro else []) + [render_section(s, day, tags, hints) for s in model["sections"]])
    write(post_path(day), f"---\n{front}---\n\n{text}\n")
    save_notes(day, ids, model.get("notes") or {})
    save_ours(day, model.get("ours"))
    save_letter(day, model.get("letter"))
    return {"rev": revision(day), "checks": checks(day)}


def checks(day):
    """[{ok, must, text, at, cmd}]: what is left. `must` items keep the post a draft."""
    text = read(post_path(day))
    front, body = split_post(text)
    values, out = front_values(front), []

    def add(ok, label, at="", must=True, cmd=""):
        out.append({"ok": bool(ok), "must": must, "text": label, "at": at, "cmd": cmd})
    names = {"title": "Title", "summary": "Summary", "description": "Google description (this week's hook)",
             "forecast_period": "Forecast period", "model_cycles": "Model cycles in the snow totals note"}
    for k, label in names.items():
        v = str(values.get(k) or "")
        add(v and "[UPDATE" not in v, f"{label} written", "top" if k != "model_cycles" else "snow-table")
    for s in parse_sections(body, day):
        whole = s["text"] + s.get("up", "") + s.get("down", "")
        add(whole.strip() and "[UPDATE" not in whole, f"{s['heading']} written", s["id"])
        for name in dict.fromkeys(m.group(1) for m in TOKEN.finditer(s["text"])):
            fig = s["figs"].get(name)
            if fig is None:
                add(False, f"{s['heading']}: no figure file called {name}", s["id"])
                continue
            if not (fx_dir(day) / name).is_file():
                add(False, f"{s['heading']}: the file {name} is missing", s["id"])
            if not fig["alt"]:
                add(False, f"{s['heading']}: {name} needs a description (for people who cannot see it)", s["id"])
            if not fig["caption"]:
                add(False, f"{s['heading']}: {name} has no caption", s["id"], must=False)
    if values.get("thumbnail"):
        add((ROOT / str(values["thumbnail"])).is_file(), "Lead photo file found", "top")
        add(values.get("thumbnail_alt"), "Lead photo has a description", "top")
    first, folder = friday(day).isoformat(), f"assets/images/{fx_dir(day).name}"
    add((fx_dir(day) / "plume_data.json").exists(), "Snow map data saved for this post", "snow-table",
        cmd=f"python scripts/post_plume.py --start {first} --days 3 --out {folder}")
    add(any(s["total"] for s in load_ours(day)["sites"]), "Your weekend totals filled in", "snow-table", must=False)
    add((ROOT / "data" / "forecasts" / f"nbm_snapshot_{first}.json").exists(),
        "NBM snapshot saved (needed to score the weekend, cannot be made later)", must=False,
        cmd=f"python scripts/nbm_snapshot.py --first-day {first}")
    return out


def finish(day, draft):
    """Make the smaller figure copies, then take the post out of draft if nothing that matters is left."""
    log = ""
    if not draft:
        r = subprocess.run([sys.executable, str(ROOT / "scripts" / "web_figures.py"), str(post_path(day))],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=ROOT)
        if r.returncode:
            raise Problem("Making the smaller figures failed: " + (r.stderr.strip().splitlines() or ["unknown error"])[-1])
        log = r.stdout.strip()
        email_photo(day, front_values(split_post(read(post_path(day)))[0]))
    left = [c["text"] for c in checks(day) if c["must"] and not c["ok"]]
    if draft or not left:
        front, body = split_post(read(post_path(day)))
        front = re.sub(r"^published:.*\n", "", front, flags=re.M)
        front = re.sub(r"(?m)^(format: simple\n)", r"\1published: false\n", front, count=1) if draft else front
        write(post_path(day), f"---\n{front}---\n{body}")
    return {"left": left, "log": log, "post": load(day)}


# ---------------------------------------------------------------- figures

def fx_file(folder, name):
    if not name or name != Path(name).name or "\\" in name or Path(name).suffix.lower() not in IMAGE_EXT:
        raise Problem("That is not a figure in this week's folder.")
    if not (folder / name).is_file():
        raise Problem(f"{name} is not in {folder.name}.", 404)
    return folder / name


def free_name(folder, stem, ext):
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", stem).strip("-") or "figure"
    name, n = stem + ext, 2
    while (folder / name).exists():
        name, n = f"{stem}-{n}{ext}", n + 1
    return name


def upload(day, name, data):
    from PIL import Image
    try:
        im = Image.open(io.BytesIO(data))
        kind = im.format
        im.verify()
    except Exception:
        raise Problem(f"{name or 'That file'} is not an image this can read. Use PNG, JPG, GIF or WebP.")
    if kind not in IMAGE_TYPES:
        raise Problem(f"{kind} images do not work on the site. Save it as PNG, JPG, GIF or WebP.")
    name = free_name(fx_dir(day), Path(name).stem, IMAGE_TYPES[kind])
    fx_dir(day).mkdir(parents=True, exist_ok=True)
    (fx_dir(day) / name).write_bytes(data)
    return {"name": name, "images": images(day)}


def pick(day, name):
    """Copy a candidate up into the post's folder. The candidate stays where it is."""
    src = fx_file(fx_dir(day) / "candidates", name)
    same = fx_dir(day) / name
    if same.is_file() and same.read_bytes() == src.read_bytes():
        return {"name": name, "images": images(day)}
    new = free_name(fx_dir(day), src.stem, src.suffix.lower())
    shutil.copyfile(src, fx_dir(day) / new)
    return {"name": new, "images": images(day)}


def combine(day, data):
    """Two to four figures from this week's folder as one new figure."""
    d = fx_dir(day)
    paths = [fx_file(d / "candidates" if f.get("candidate") else d, f.get("name", "")) for f in data.get("figures", [])]
    name = figure_tools.combine(paths, bool(data.get("stacked")), data.get("gap", 12), d, free_name)
    return {"name": name, "images": images(day)}


CATALOGS = {   # the forecast tools pages: what their viewer element carries, and their scripts
    "synoptic": ("", ["model-tools-synoptic.js"]),
    "precip": ('data-page="precip"', ["uw-soundings.js", "post-plume-map.js", "nbm-cloud-chart.js", "model-tools-areas.js"]),
    "level": ('data-page="level"', ["uw-soundings.js", "model-tools-areas.js"]),
    "lowland": ("", ["model-tools-lowland-snow.js"]),
    "satellite": (None, ["satellite-loop.js"]),
}


def catalog_page(name):
    """A bare page that runs a forecast tool's catalog and keeps what it hands to the viewer, so the loop maker has the same maps."""
    if name not in CATALOGS:
        raise Problem("Not found.", 404)
    attrs, scripts = CATALOGS[name]
    if attrs is None:
        remote = (yaml.safe_load(read(ROOT / "_config.yml")) or {}).get("satellite_data_url", "")
        attrs = f'data-remote="{html.escape(remote)}" data-local="/assets/images/satellite" data-data="/assets/data/"'
    tags = "".join(f'<script src="/assets/{s}"></script>' for s in scripts)
    return (f'<!DOCTYPE html><div id="viewer" {attrs}></div><script>window.CMWViewer = {{ mount: (el, cfg) => {{ window.catalog = cfg; }} }};</script>{tags}')


# ---------------------------------------------------------------- preview

class Preview:
    """A copy of the layouts and this one post, built by a Jekyll process that stays open (a rebuild takes about 0.2 s)."""

    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="cmw-post-editor-"))
        self.lock, self.proc = threading.Lock(), None

    def build(self, day):
        with self.lock:
            src = self.dir / "src"
            for d in ("_layouts", "_includes", "_data"):
                shutil.copytree(ROOT / d, src / d, dirs_exist_ok=True)
            shutil.rmtree(src / "_posts", ignore_errors=True)
            (src / "_posts").mkdir()
            shutil.copyfile(ROOT / "_config.yml", src / "_config.yml")
            shutil.copyfile(post_path(day), src / "_posts" / post_path(day).name)
            if self.proc is None or self.proc.poll() is not None:
                ruby = shutil.which("ruby")
                if not ruby:
                    raise Problem("The preview needs Ruby and Jekyll, and Ruby was not found. Your writing is still saved.")
                self.proc = subprocess.Popen([ruby, str(HERE / "preview.rb"), str(src), str(self.dir / "site")], stdin=subprocess.PIPE,
                                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
            try:
                self.proc.stdin.write("build\n")
                self.proc.stdin.flush()
                reply = self.proc.stdout.readline().strip()
            except OSError:
                reply = ""
            if reply != "ok":
                raise Problem("Preview failed: " + (reply or "Jekyll did not start. Try `jekyll build` to see why."))
            return {"url": f"/posts/{day}-weekend-forecast.html"}

    def close(self):
        if self.proc and self.proc.poll() is None:
            self.proc.stdin.close()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        shutil.rmtree(self.dir, ignore_errors=True)


# ---------------------------------------------------------------- server

# outside scripts (analytics, the sign-up pop-up) and the service worker stay off in the preview
PREVIEW_CSP = "default-src 'self' data: blob: 'unsafe-inline'; worker-src 'none'; frame-ancestors 'self'"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, body, kind="application/json", status=200, extra=()):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", kind + ("; charset=utf-8" if kind.startswith("text/") or "json" in kind or "javascript" in kind else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def handle_one(self, work):
        # Only this computer's own page may talk to the server: the Host check stops a website that points its name at 127.0.0.1
        try:
            if self.headers.get("Host") not in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"):
                raise Problem("Not allowed.", 403)
            work()
        except newsletter.NewsletterError as e:
            self.close_connection = True
            self.reply({"error": str(e), "exists": isinstance(e, newsletter.DraftExists)}, status=400)
        except (Problem, figure_tools.FigureError) as e:
            self.close_connection = True
            self.reply({"error": str(e)}, status=getattr(e, "status", 400))
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            self.close_connection = True
            print(f"{self.path}: {type(e).__name__}: {e}", file=sys.stderr)
            self.reply({"error": f"{type(e).__name__}: {e}"}, status=500)

    def do_GET(self):
        self.handle_one(self.get)

    def do_POST(self):
        self.handle_one(self.post)

    @staticmethod
    def day(value):
        try:
            return date.fromisoformat(value or "").isoformat()
        except ValueError:
            raise Problem("Pick a date first.")

    def get(self):
        url = urlsplit(self.path)
        path, query = unquote(url.path), parse_qs(url.query)
        if path == "/":
            page = read(HERE / "index.html").replace("__TOKEN__", self.server.token).replace("__DATE__", self.server.start)
            self.reply(page.encode("utf-8"), "text/html", extra=[("X-Frame-Options", "DENY")])
        elif path == "/api/posts":
            days = sorted((p.name[:10] for p in (ROOT / "_posts").glob("*-weekend-forecast.md")), reverse=True)
            self.reply({"posts": days})
        elif path == "/api/post":
            self.reply(load(self.day(query.get("date", [""])[0])))
        elif path == "/loops":
            page = read(HERE / "loops.html").replace("__TOKEN__", self.server.token).replace("__DATE__", self.day(query.get("date", [""])[0]))
            self.reply(page.encode("utf-8"), "text/html", extra=[("X-Frame-Options", "DENY")])
        elif path == "/loops/catalog":
            self.reply(catalog_page(query.get("page", [""])[0]).encode("utf-8"), "text/html")
        elif path == "/api/images":
            self.reply(images(self.day(query.get("date", [""])[0])))
        elif path == "/newsletter":
            page = letter_html(self.day(query.get("date", [""])[0]), local=True)[0]
            page = re.sub(r'href="[^"]*"', 'href="#"', page).replace("*|LIST_ADDRESSLINE|*", "(your mailing address, added by Mailchimp)")
            self.reply(page.encode("utf-8"), "text/html", extra=[("Content-Security-Policy", PREVIEW_CSP)])
        else:
            self.static(path.lstrip("/"))

    def own_file(self, url):
        """The file behind one of our own image addresses (the site's own maps), else None."""
        u = urlsplit(url)
        path = unquote(u.path).lstrip("/")
        if u.hostname not in ("127.0.0.1", "localhost") or not path.startswith("assets/"):
            return None
        f = (ROOT / path).resolve()
        return f if f.is_relative_to((ROOT / "assets").resolve()) and f.is_file() else None

    def static(self, path):
        """The built post, or one of the site's own files it uses. Nothing else in the repo is served."""
        built = re.fullmatch(r"posts/[\d-]+-weekend-forecast\.html", path)
        base = self.server.preview.dir / "site" if built else ROOT
        f = (base / path).resolve()
        allowed = built or path in ("style.css", "posts/post-style.css") or path.startswith("assets/")
        if not allowed or not f.is_relative_to(base.resolve() if built else (ROOT / path.split("/")[0]).resolve()) or not f.is_file():
            raise Problem("Not found.", 404)
        self.reply(f.read_bytes(), mimetypes.guess_type(f.name)[0] or "application/octet-stream",
                   extra=[("Content-Security-Policy", PREVIEW_CSP)] if built else [])

    def post(self):
        if not secrets.compare_digest(self.headers.get("X-Editor-Token", ""), self.server.token):
            raise Problem("This page is from an earlier run of the editor. Reload it.", 403)
        size = int(self.headers.get("Content-Length") or 0)
        if size > MAX_UPLOAD:
            raise Problem(f"That file is over {MAX_UPLOAD // 1_000_000} MB.", 413)
        raw = self.rfile.read(size)
        url = urlsplit(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        day = self.day(query.get("date"))
        if url.path == "/api/preview":   # has its own lock, so writing is never held up by a build
            return self.reply(self.server.preview.build(day))
        if url.path in ("/api/loop/check", "/api/loop/make"):   # downloads can take a minute, so these do not hold up saving either
            data = json.loads(raw or b"{}")
            maps = figure_tools.Maps(self.server.preview.dir / "maps", self.own_file)
            if url.path == "/api/loop/check":
                return self.reply({"sizes": maps.sizes([str(u) for u in data.get("urls", [])])})
            return self.reply(figure_tools.make_loop(maps, data, fx_dir(day) / "candidates", free_name))
        with self.server.lock:
            if url.path == "/api/upload":
                return self.reply(upload(day, query.get("name", ""), raw))
            data = json.loads(raw or b"{}")
            if url.path == "/api/new":
                new_post(day)
                return self.reply(load(day))
            if url.path == "/api/save":
                return self.reply(save(day, data))
            if url.path == "/api/pick":
                return self.reply(pick(day, data.get("name", "")))
            if url.path == "/api/combine":
                return self.reply(combine(day, data))
            if url.path == "/api/newsletter":
                return self.reply(draft_letter(day, data.get("replace") is True))
            if url.path == "/api/finish":
                return self.reply(finish(day, bool(data.get("draft"))))
        raise Problem("Not found.", 404)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False   # on Windows, reuse would let two editors share one port


def serve(start, port=4100):
    for p in range(port, port + 20) if port else (0,):
        try:
            server = Server(("127.0.0.1", p), Handler)
            break
        except OSError:
            continue
    else:
        sys.exit(f"No free port from {port} to {port + 19}.")
    server.token, server.start = secrets.token_urlsafe(24), start
    server.lock, server.preview = threading.Lock(), Preview()
    return server


def main():
    today = date.today()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("date", nargs="?", type=date.fromisoformat, default=today + timedelta(days=(3 - today.weekday()) % 7),
                    help="the post's date, YYYY-MM-DD (default: the coming Thursday)")
    ap.add_argument("--port", type=int, default=4100)
    ap.add_argument("--no-open", action="store_true", help="do not open the browser")
    args = ap.parse_args()
    server = serve(args.date.isoformat(), args.port)
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"Post editor: {url}  (Ctrl+C to stop)", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.preview.close()
        server.server_close()


if __name__ == "__main__":
    main()
