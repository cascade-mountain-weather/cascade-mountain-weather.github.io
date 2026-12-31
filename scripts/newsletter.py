"""The weekly email, built from the forecast post and saved in Mailchimp as a draft. Used by scripts/post_editor.py.

It only makes drafts. There is no code here that sends or schedules an email: you do that in Mailchimp.

The Mailchimp API key is read from ~/.cmw-mailchimp-key (a text file with only the key) or the MAILCHIMP_API_KEY environment
variable. The key can do anything in the account, so it never goes in the repo, in a log or to the browser page.
The email's layout is scripts/post_editor/newsletter.html.
"""
import base64
import html
import json
import os
import re
import ssl
import urllib.error
import urllib.request
from datetime import timedelta
from pathlib import Path

import certifi

SITE = "https://www.cascademountainweather.com"
KEY_FILE = Path.home() / ".cmw-mailchimp-key"
LAYOUT = Path(__file__).resolve().parent / "post_editor" / "newsletter.html"
TRACK = "?utm_source=mailchimp&amp;utm_medium=email"   # also tells the site not to show subscribers the sign-up pop-up
CERTS = ssl.create_default_context(cafile=certifi.where())   # Python on Windows can lack the certificates these sites use
FIELDS = ("subject", "preview", "points", "tip")


class NewsletterError(Exception):
    pass


class DraftExists(NewsletterError):
    """There is already a draft with this name; replacing it needs a yes."""


def dates(friday):
    sunday = friday + timedelta(days=2)
    return f"{friday:%B} {friday.day}-" + (str(sunday.day) if friday.month == sunday.month else f"{sunday:%B} {sunday.day}")


def best_bet(text):
    """The words after "Best bet this weekend:" in the winners section, or ""."""
    m = re.search(r"\*\*Best bet[^*]*\*\*:?\s*(.+)", text)
    return "" if not m or "[UPDATE" in m.group(1) else m.group(1).strip()


def defaults(friday, winners_text):
    return {"subject": f"CMW weekend forecast for {dates(friday)}", "tip": best_bet(winners_text)}


def inline(text):
    """One paragraph: escaped, with **bold**, *italic* and [links](https://...) kept."""
    t = html.escape(" ".join(text.split()))
    t = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2" style="color:#2a5298;">\1</a>', t)
    return re.sub(r"\*([^*|]+)\*", r"<em>\1</em>", re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t))


def paragraphs(text):
    return "".join(f'<p style="margin:0 0 16px;">{inline(p)}</p>' for p in re.split(r"\n\s*\n", text.strip()) if p.strip())


def build(friday, post_url, summary, letter, fallback, photo="", photo_alt="", logo=f"{SITE}/assets/images/icon-512.png"):
    """The email as HTML. `letter` is what was typed in the newsletter card; empty boxes use `fallback`."""
    get = lambda k: (letter.get(k) or "").strip() or fallback.get(k, "")
    points, tip = paragraphs(get("points")), get("tip")
    parts = {
        "SUBJECT": html.escape(get("subject")), "PREVIEW": html.escape(get("preview")), "HEADING": f"{dates(friday)} Weekend Forecast",
        "SUMMARY": paragraphs(summary), "SITE": SITE, "POST": html.escape(post_url), "TRACK": TRACK, "LOGO": html.escape(logo),
        "PHOTO": f'<tr><td style="padding:0 24px 24px;"><a href="{html.escape(post_url)}{TRACK}"><img src="{html.escape(photo)}" width="552" '
                 f'alt="{html.escape(photo_alt)}" style="display:block;width:100%;height:auto;border:0;"></a></td></tr>' if photo else "",
        "POINTS": f'<tr><td style="padding:0 24px;">{points}</td></tr>' if points else "",
        "TIP": '<tr><td style="padding:16px 24px;border-top:1px solid #cbd5e1;"><h2 style="margin:0 0 4px;font-size:18px;color:#1e3c72;">'
               f'💡 Tip of the week</h2><p style="margin:0;">{inline(tip)}</p></td></tr>' if tip else "",
    }
    layout = re.sub(r"<!--.*?-->\n?", "", LAYOUT.read_text(encoding="utf-8"), flags=re.S)   # notes to us, not to subscribers
    return re.sub(r"\{\{(\w+)\}\}", lambda m: parts[m.group(1)], layout)


# ---------------------------------------------------------------- Mailchimp

def is_live(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=20, context=CERTS) as r:
            return r.status == 200
    except urllib.error.HTTPError:
        return False
    except OSError as e:
        raise NewsletterError(f"Could not reach the live site to check it: {e}")


def read_key():
    if KEY_FILE.exists():
        raw = KEY_FILE.read_bytes()   # PowerShell and Notepad may save it as UTF-16
        key = raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig", errors="replace").strip()
    else:
        key = os.environ.get("MAILCHIMP_API_KEY", "").strip()
    if not key:
        raise NewsletterError(f"No Mailchimp key yet. In Mailchimp go to Account, Extras, API keys, make one, and save it alone in {KEY_FILE}")
    if not re.fullmatch(r"[0-9A-Za-z]+-[a-z]+\d+", key):   # the end names the server the key is sent to, so check it
        raise NewsletterError(f"The Mailchimp key in {KEY_FILE} does not look right. It should end in something like -us6.")
    return key


def mailchimp(method, path, body=None):
    key = read_key()
    req = urllib.request.Request(f"https://{key.rsplit('-', 1)[1]}.api.mailchimp.com/3.0{path}", method=method,
                                 data=None if body is None else json.dumps(body).encode("utf-8"),
                                 headers={"Authorization": "Basic " + base64.b64encode(f"key:{key}".encode()).decode(),
                                          "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=40, context=CERTS) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read()).get("detail", "")
        except ValueError:
            detail = ""
        raise NewsletterError("Mailchimp did not accept the key." if e.code == 401 else f"Mailchimp said no ({e.code}): {detail}")
    except OSError as e:
        raise NewsletterError(f"Could not reach Mailchimp: {e}")


def make_draft(friday, subject, preview, content, replace=False):
    """Create the draft, or rewrite the one with the same name if `replace`. Returns its name."""
    title = f"{dates(friday)} Weekend Forecast"
    lists = mailchimp("GET", "/lists?count=10&fields=lists.id,lists.name,lists.campaign_defaults")["lists"]
    if len(lists) != 1:
        raise NewsletterError(f"Expected one Mailchimp audience and found {len(lists)}, so no draft was made.")
    audience = lists[0]
    recent = mailchimp("GET", f"/campaigns?count=50&sort_field=create_time&sort_dir=DESC&list_id={audience['id']}"
                              "&fields=campaigns.id,campaigns.status,campaigns.create_time,campaigns.settings.title")["campaigns"]
    # names repeat from year to year, so only this season's count
    same = [c for c in recent if c["settings"].get("title") == title and c["create_time"][:10] > (friday - timedelta(days=60)).isoformat()]
    if any(c["status"] != "save" for c in same):
        raise NewsletterError(f'"{title}" has already been sent or scheduled in Mailchimp, so no draft was made.')
    if same and not replace:
        raise DraftExists(f'There is already a draft called "{title}" in Mailchimp. Replacing it loses any changes you made to it there.')
    settings = {"subject_line": subject, "preview_text": preview, "title": title, "from_name": audience["campaign_defaults"]["from_name"],
                "reply_to": audience["campaign_defaults"]["from_email"]}
    if same:
        campaign = same[0]["id"]
        mailchimp("PATCH", f"/campaigns/{campaign}", {"settings": settings})
    else:
        campaign = mailchimp("POST", "/campaigns", {"type": "regular", "recipients": {"list_id": audience["id"]}, "settings": settings})["id"]
    mailchimp("PUT", f"/campaigns/{campaign}/content", {"html": content})
    return title
