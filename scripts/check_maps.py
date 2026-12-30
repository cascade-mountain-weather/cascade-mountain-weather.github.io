"""Open each map page as a phone and check that its first map loads. Run weekly by .github/workflows/map_check.yml.

    python scripts/check_maps.py [base address]

The maps come from other people's servers, so an outage or a changed address shows up here before a visitor finds it.
Only the map each page opens with is checked. Exit code 1 when one does not load (Job Alerts then opens an issue).
"""
import sys

from playwright.sync_api import sync_playwright

PAGES = ["tools/model-tools-precipitation.html", "tools/model-tools-synoptic.html", "tools/model-tools-freezing-level.html",
         "tools/model-tools-lowland-snow.html", "tools/satellite-loop.html", "outlooks/subseasonal.html", "outlooks/seasonal.html"]
SHOWN = """() => { const p = document.querySelector('#viewer .mv-pane'); if (!p) return false;
  const fail = p.querySelector('.mv-fail'), img = p.querySelector('.mv-img');
  return !fail.hidden ? 'failed' : img.naturalWidth > 0 && !img.classList.contains('is-loading') ? 'ok' : false; }"""


def main():
    base = (sys.argv[1] if len(sys.argv) > 1 else "https://www.cascademountainweather.com").rstrip("/")
    bad = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        for path in PAGES:
            page = browser.new_page(viewport={"width": 390, "height": 844})
            page.route("**/*google*/**", lambda r: r.abort())   # not a visitor
            try:
                page.goto(f"{base}/{path}", wait_until="domcontentloaded", timeout=30000)
                result = page.wait_for_function(SHOWN, timeout=45000).json_value()
            except Exception as e:
                result = str(e).splitlines()[0]
            bad += result != "ok"
            print("ok  " if result == "ok" else "FAIL", path, "" if result == "ok" else result)
            page.close()
        browser.close()
    sys.exit(bool(bad))


if __name__ == "__main__":
    main()
