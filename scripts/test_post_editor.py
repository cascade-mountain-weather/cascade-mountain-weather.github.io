"""Checks scripts/post_editor.py in a temporary copy of the files it uses, never in the repo. A few seconds.

    python scripts/test_post_editor.py
"""
import copy
import http.client
import io
import json
import shutil
import tempfile
import threading
from pathlib import Path

from PIL import Image

import post_editor as pe

DAY = "2027-01-28"


def sandbox():
    root = Path(tempfile.mkdtemp(prefix="cmw-editor-test-"))
    for d in ("_layouts", "_includes", "_data"):
        shutil.copytree(pe.ROOT / d, root / d)
    for f in ("_config.yml", "style.css", "posts/TEMPLATE-post.md", "data/outlines/TEMPLATE-outline.txt", "scripts/web_figures.py"):
        (root / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(pe.ROOT / f, root / f)
    (root / "_posts").mkdir()
    (root / ".git_token").write_text("secret")
    return root


def png(color, size=(2400, 1200)):
    b = io.BytesIO()
    Image.effect_noise(size, 60).convert("RGB").save(b, "PNG") if color == "noise" else Image.new("RGB", size, color).save(b, "PNG")
    return b.getvalue()


def main():
    pe.ROOT = root = sandbox()
    server = pe.serve(DAY, 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_port

    def call(method, path, body=None, token=server.token, host=None):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        data = body if isinstance(body, bytes) else None if body is None else json.dumps(body).encode()
        c.request(method, path, data, {"X-Editor-Token": token, "Host": host or f"127.0.0.1:{port}"})
        r = c.getresponse()
        raw = r.read()
        c.close()
        return r.status, json.loads(raw) if "json" in r.headers["Content-Type"] else raw

    q = f"?date={DAY}"
    try:
        # who may talk to it, and what it serves
        assert call("GET", "/", host="evil.example")[0] == 403
        assert call("POST", "/api/new" + q, {}, token="wrong")[0] == 403
        for bad in ("/.git_token", "/assets/../.git_token", "/assets/%2e%2e/.git_token", "/_config.yml", "/assets/..%5c.git_token"):
            assert call("GET", bad)[0] == 404, bad
        assert call("GET", "/style.css")[0] == 200

        # a new post is a draft with every box empty and its hints shown
        assert call("GET", "/api/post" + q)[0] == 404
        status, p = call("POST", "/api/new" + q, {})
        assert status == 200 and p["draft"], p
        assert p["fields"]["forecast_period"] == "29-31 January 2027" and pe.period("2026-12-31") == "1-3 January 2027"
        assert pe.period("2027-01-07") == "8-10 January 2027" and pe.period("2026-10-29") == "30 October - 1 November 2026"
        assert [s["id"] for s in p["sections"]] == ["recap", "synoptic", "local", "snow-table", "winners", "mid-range", "long-term"]
        assert all(s["hint"] for s in p["sections"] if s["id"] != "winners") and not p["sections"][0]["text"]
        assert "how we did" in p["notes"]["recap"] and "reel hook" in p["notes"]["_last"]
        assert call("POST", "/api/new" + q, {})[0] == 400   # never over an existing post

        # saving an untouched post changes nothing that is read back
        before = pe.read(pe.post_path(DAY))
        call("POST", "/api/save" + q, p)
        again = call("GET", "/api/post" + q)[1]
        for k in set(p) - {"rev", "checks"}:
            assert again[k] == p[k], (k, again[k], p[k])
        assert "[UPDATE: about 4 sentences" in before and "[UPDATE: about 4 sentences" in pe.read(pe.post_path(DAY))
        p = again

        # figures
        up = call("POST", f"/api/upload{q}&name=my%20map%20(1).png", png("noise"))[1]
        assert up["name"] == "my-map-1.png"
        assert call("POST", f"/api/upload{q}&name=my%20map%20(1).png", png("red"))[1]["name"] == "my-map-1-2.png"
        assert call("POST", f"/api/upload{q}&name=x.png", b"<script>")[0] == 400
        (pe.fx_dir(DAY) / "candidates" / "local wind.png").write_bytes(png("blue"))
        assert call("POST", "/api/pick" + q, {"name": "local wind.png"})[1]["name"] == "local-wind.png"
        assert (pe.fx_dir(DAY) / "candidates" / "local wind.png").exists()
        assert call("POST", "/api/pick" + q, {"name": "../../../../.git_token"})[0] == 400

        # our totals: the table is there before any file is, an untouched one writes nothing, and what is typed is what gets scored
        path = pe.fx_dir(DAY) / "ours.json"
        p = call("GET", "/api/post" + q)[1]
        assert p["ours"]["days"] == ["Fri", "Sat", "Sun"] and len(p["ours"]["sites"]) >= 9 and not path.exists()
        p["rev"] = call("POST", "/api/save" + q, p)[1]["rev"]
        assert not path.exists()
        p["ours"]["sites"][0].update(days=["4-6", "", "2"], total="8-12")
        assert call("POST", "/api/save" + q, p)[0] == 200
        import score_forecast
        score_forecast.FX_DIR = pe.fx_dir(DAY).parent
        scored = score_forecast.load_ours_json(pe.friday(DAY).isoformat())
        assert {k: list(v) for k, v in scored["Mt. Baker"].items()} == {"total": [8, 12], "day1": [4, 6], "day3": [2, 2]}, scored["Mt. Baker"]
        assert [f"{t:%a %H}" for t in scored["_windows"]["total"]] == ["Fri 00", "Mon 12"]

        # awkward writing survives a save and a load exactly
        ours = {"_windows": {"days": [{"label": d} for d in ("Fri", "Sat", "Sun")]}, "Mt. Baker": {"days": ["—"] * 3, "total": "—", "precip": "—"}}
        (pe.fx_dir(DAY) / "ours.json").write_text(json.dumps(ours, ensure_ascii=False), encoding="utf-8")
        p = call("GET", "/api/post" + q)[1]
        p["fields"].update(title='Pow "day": 50% off & more \\ 🎿', summary="It's cold. Really.", description="Hook: wind. Stevens Pass.",
                           model_cycles="NBM 19Z", thumbnail="my-map-1.png", thumbnail_alt='A "map"')
        by = {s["id"]: s for s in p["sections"]}
        for s in p["sections"]:
            s["text"] = "Written."
        by["recap"].update(text='First *para* with `code`, 5 < 6 & "quotes".\n\n[[fig: my-map-1.png]]\n\n[[fig: my-map-1-2.png]]\n\nSecond para.\n\n### Small heading\n\n- a\n- b',
                           figs={"my-map-1.png": {"alt": 'Say "hi" <b>', "caption": "NBM & HRRR, <10 in", "size": ""}, "my-map-1-2.png": {"alt": "Red", "caption": "Red", "size": "full"}})
        by["winners"].update(up="Mt. Baker: deep, 30-40 in\nFriday: go", down="", text="**Best bet this weekend:** Friday")
        p["notes"]["recap"] = "- what fell / where: lots\n2. not a heading"
        p["ours"]["sites"][0].update(days=["4-6", "", "2"], total="8-12")
        sent = copy.deepcopy(p)
        status, r = call("POST", "/api/save" + q, p)
        assert status == 200, r
        got = call("GET", "/api/post" + q)[1]
        assert got["fields"] == sent["fields"], got["fields"]
        for a, b in zip(got["sections"], sent["sections"]):
            assert all(a[k] == b[k] for k in ("text", "heading", "figs") + (("up", "down") if "up" in b else ())), (a, b)
        assert got["ours"] == sent["ours"] and got["notes"]["recap"] == "- what fell / where: lots\n 2. not a heading"
        assert got["notes"]["synoptic"] == sent["notes"]["synoptic"]

        # a stale page may not save over a change made elsewhere
        post = pe.post_path(DAY)
        post.write_text(pe.read(post).replace("Second para.", "Second para, by hand."), encoding="utf-8")
        assert call("POST", "/api/save" + q, dict(sent, rev=got["rev"]))[0] == 409
        assert "by hand" in pe.read(post)

        # the preview is the site's own page
        status, built = call("POST", "/api/preview" + q, {})
        assert status == 200, built
        page = call("GET", built["url"])[1].decode()
        for want in ("<h2>1. State of the Snowpack</h2>", "<h2>7. Long-Term Outlook</h2>", '<a href="#winners">Recommended Spots</a>',
                     "<strong>Mt. Baker</strong>: deep", "(NBM 19Z)", "20270128_fx/plume_data.json", "by hand.",
                     "Say &quot;hi&quot; &lt;b&gt;", 'class="figure-slot size-full"', "low-confidence territory"):
            assert want in page, want
        assert "Losers" not in page and "[UPDATE" not in page and "markdown=" not in page and "{#" not in page
        assert page.count("<details") == page.count("</details>") and page.count("<div") == page.count("</div>")

        # finish: stays a draft while something is missing, and a later save keeps the smaller copies linked
        r = call("POST", "/api/finish" + q, {})[1]
        assert r["left"] == ["Snow map data saved for this post"] and r["post"]["draft"], r["left"]
        (pe.fx_dir(DAY) / "plume_data.json").write_text("{}")
        r = call("POST", "/api/finish" + q, {})[1]
        assert not r["left"] and not r["post"]["draft"]
        assert 'data-full="../assets/images/20270128_fx/my-map-1.png"' in pe.read(post) and "thumbnail_web" in pe.read(post)
        p = r["post"]
        p["sections"][0]["figs"]["my-map-1.png"]["caption"] = "New caption"
        assert call("POST", "/api/save" + q, p)[0] == 200
        text = pe.read(post)
        assert "New caption" in text and "data-full" in text and "thumbnail_web" in text and "published:" not in text
        assert call("POST", "/api/finish" + q, {"draft": True})[1]["post"]["draft"]

        # combining figures, and loops (from the site's own files, so nothing is downloaded)
        figs = [{"name": "my-map-1.png"}, {"name": "local wind.png", "candidate": True}]
        side = call("POST", "/api/combine" + q, {"figures": figs, "stacked": False, "gap": 12})[1]["name"]
        tall = call("POST", "/api/combine" + q, {"figures": figs, "stacked": True, "gap": 0})[1]["name"]
        assert Image.open(pe.fx_dir(DAY) / side).size == (3012, 750) and Image.open(pe.fx_dir(DAY) / tall).size == (2400, 2400)
        assert call("POST", "/api/combine" + q, {"figures": figs[:1]})[0] == 400
        (root / "assets" / "data").mkdir(parents=True)
        for i, c in enumerate(("red", "green", "blue", "orange")):
            (root / "assets" / "data" / f"f{i}.png").write_bytes(png(c, (901, 601)))
        site = f"http://127.0.0.1:{port}/assets/"
        urls = [f"{site}data/f{i}.png" for i in range(5)]   # the last is missing
        assert call("POST", "/api/loop/check" + q, {"urls": [urls[0], urls[4], site + "../.git_token", "file:///etc/hosts"]})[1] == {"sizes": [[901, 601], None, None, None]}
        spec = {"frames": [{"url": u, "label": "Fri Jan 29 4 PM PST"} for u in urls], "seconds": 0.5, "name": "UW <b>wind</b>", "source": "Source: UW", "width": 600}
        d = call("POST", "/api/loop/make" + q, spec)[1]
        gif = Image.open(pe.fx_dir(DAY) / "candidates" / d["name"])
        assert d["name"] == "uw-wind.gif" and (d["frames"], d["missing"], gif.n_frames) == (4, 1, 4) and gif.width == 600 and gif.height > 400
        r = call("POST", "/api/combine" + q, {"figures": [{"name": "uw-wind.gif", "candidate": True}, figs[0]], "stacked": True})[1]
        assert Image.open(pe.fx_dir(DAY) / r["name"]).n_frames == 4
        cropped = call("POST", "/api/loop/make" + q, dict(spec, strip=False, crop={"w": 100, "h": 50, "parts": [[0, 0, 200, 100, 0, 0, 100, 50]]}))[1]
        assert (cropped["name"], cropped["width"], cropped["height"]) == ("uw-wind-2.gif", 100, 50)
        assert call("POST", "/api/loop/make" + q, dict(spec, frames=spec["frames"] * 40))[0] == 400
        try:
            import imageio_ffmpeg
        except ImportError:
            print("skipped the MP4 check (imageio-ffmpeg is not installed)")
        else:
            d = call("POST", "/api/loop/make" + q, dict(spec, kind="mp4", shape="post"))[1]
            film = imageio_ffmpeg.read_frames(str(pe.fx_dir(DAY) / "candidates" / d["name"]))
            meta = next(film)
            film.close()
            assert meta["size"] == (1080, 1350) and meta["codec"] == "h264" and meta["duration"] >= 8, meta

        # the key may have been saved as UTF-16
        keyfile = root / "key"
        keyfile.write_text("a" * 32 + "-us6\n", encoding="utf-16")
        pe.newsletter.KEY_FILE = keyfile
        assert pe.newsletter.read_key() == "a" * 32 + "-us6"

        # newsletter: built from the post, kept across a save, and only ever a draft (Mailchimp and the live site are faked)
        p = call("GET", "/api/post" + q)[1]
        assert p["letter_hints"] == {"subject": "CMW weekend forecast for January 29-31", "tip": "Friday"}
        p["letter"].update(preview="Snow & wind", points="One **big** <b>\n\nTwo [map](https://example.com/a?b=1&c=2)")
        assert call("POST", "/api/save" + q, p)[0] == 200 and call("GET", "/api/post" + q)[1]["letter"] == p["letter"]
        page = call("GET", "/newsletter" + q)[1].decode()
        assert "January 29-31 Weekend Forecast" in page and "my-map-1-email.jpg" in page and "{{" not in page and "&lt;b&gt;" in page
        assert (pe.fx_dir(DAY) / "web" / "my-map-1-email.jpg").exists()
        news, sent_calls, campaigns, live = pe.newsletter, [], [], []

        def fake(method, path, body=None):
            sent_calls.append((method, path.split("?")[0], body))
            if path.startswith("/lists"):
                return {"lists": [{"id": "L", "campaign_defaults": {"from_name": "CMW", "from_email": "a@example.com"}}]}
            if method == "GET":
                return {"campaigns": campaigns}
            return {"id": "C"}
        news.mailchimp, news.read_key, news.is_live = fake, lambda: "x-us1", lambda url: url in live
        assert "not on the live site" in call("POST", "/api/newsletter" + q, {})[1]["error"] and not sent_calls
        live += [f"{news.SITE}/posts/{DAY}-weekend-forecast.html"]
        assert "photo" in call("POST", "/api/newsletter" + q, {})[1]["error"]
        live += [f"{news.SITE}/assets/images/20270128_fx/web/my-map-1-email.jpg"]
        assert call("POST", "/api/newsletter" + q, {}) == (200, {"title": "January 29-31 Weekend Forecast"})
        assert [c[:2] for c in sent_calls] == [("GET", "/lists"), ("GET", "/campaigns"), ("POST", "/campaigns"), ("PUT", "/campaigns/C/content")]
        content = sent_calls[-1][2]["html"]
        assert "*|UNSUB|*" in content and "*|LIST_ADDRESSLINE|*" in content and 'src="/' not in content and live[1] in content
        campaigns.append({"id": "D", "status": "save", "create_time": "2027-01-28T00:00:00", "settings": {"title": "January 29-31 Weekend Forecast"}})
        assert call("POST", "/api/newsletter" + q, {})[1]["exists"] is True
        assert call("POST", "/api/newsletter" + q, {"replace": True})[0] == 200 and sent_calls[-2][:2] == ("PATCH", "/campaigns/D")
        campaigns[0]["status"] = "sent"
        assert "already been sent" in call("POST", "/api/newsletter" + q, {"replace": True})[1]["error"]
        assert not any("actions" in c[1] for c in sent_calls)
        print("ok: post editor")
    finally:
        server.shutdown()
        server.preview.close()
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    main()
