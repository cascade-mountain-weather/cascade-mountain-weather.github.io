# Cascade Mountain Weather

Jekyll site on GitHub Pages (custom domain via `CNAME`) with weekly weekend ski forecasts for Washington Cascades areas, live weather/model tools, and a forecast-evaluation page. Built by GitHub Pages' own Jekyll pipeline on push — no GitHub Actions build/deploy step for the site itself. See `PLAN.md` for the in-progress UI/feature revamp for this season.

Areas covered: Mt. Baker, Stevens Pass, Snoqualmie Pass, Blewett Pass, Crystal, Paradise, White Pass, Hurricane Ridge, Washington Pass.

## Layout

- `_config.yml`: site config, defaults, `exclude:` list (Python-only folders like `scripts/`, `data/`, and non-site docs are excluded from the build — check this list before adding new top-level files, since anything not excluded gets copied into `_site` and deployed).
- `_includes/`: `head.html` (meta/SEO/GA), `header.html`, `nav.html`, `footer.html`, `pwa-scripts.html` (header.js + service worker registration + offline banner, included on every page).
- `_layouts/`: `page.html` (default full-doc layout for standalone pages), `post.html` (wraps forecast posts in the post-header/post-content/post-footer structure), `home.html` (for `index.html` only), `area.html` (the nine area pages).
- `_posts/YYYY-MM-DD-weekend-forecast.html`: one file per forecast post, front matter + body only (no `<html>/<head>/<header>` boilerplate — that's the layout's job). Front matter fields: `title`, `description`, `keywords`, `summary` (written once: the post's Summary box prints `{{ page.summary }}`, and the homepage hero and area pages use it), optional `tagline` (homepage heading, falls back to `title`) and `subtitle`, `forecast_period` (just the date range text). The date comes from the filename. Jekyll's `permalink` in `_config.yml` keeps the historical URL scheme `/posts/YYYY-MM-DD-weekend-forecast.html`, so old links and `../assets/...` image paths inside post bodies still work unchanged.
- `posts/TEMPLATE-post.html`: copy-paste starting point for a new post (excluded from the build via `_config.yml`, never published itself). Its header comment is the one-hour writing workflow; sections run as a funnel (recap, obs, synoptic, local, totals, where to go, mid-range, outlook). Plain-text outlines live in `data/outlines/` (copy `TEMPLATE-outline.txt`); figures not yet chosen go in `assets/images/YYYYMMDD_fx/candidates/` (gitignored). `posts/archive.html` and `posts/post-style.css` remain in `posts/`, not `_posts/`, since they aren't dated posts.
- **Post editor** (Dec 2026): `python scripts/post_editor.py` opens a local page to write the post in (a box per section with its outline notes, paste or drop figures, totals table, live Jekyll preview, checklist). It writes `_posts/YYYY-MM-DD-weekend-forecast.md` from `posts/TEMPLATE-post.md` and never commits or pushes. These posts have `format: simple` in the front matter and hold only `## Heading {#id}` sections and text; `_includes/post-sections.html` adds the Summary, Contents, numbering, snow map, tool links (`_data/post_sections.yml`) and Safety. `published: false` keeps a post off the site until Finish removes it. Older `.html` posts are unchanged, and `posts/TEMPLATE-post.html` still works as a fallback. "Our call" is a table there, always shown; typing in it creates `ours.json`. Figures can be sized or combined there, and its Loop maker (`scripts/figure_tools.py`, `scripts/post_editor/loops.html`) makes GIFs and MP4s using the forecast tools' own catalogs, so a map added to a tool page is there too; a new tool page goes in `CATALOGS` in `scripts/post_editor.py`. Its newsletter card (`scripts/newsletter.py`, layout `scripts/post_editor/newsletter.html`, words in `data/newsletters/`) puts the weekly email in Mailchimp as a draft once the post is live; it must never send. The API key is in `~/.cmw-mailchimp-key`, never in the repo. After changing any of this run `python scripts/test_post_editor.py`.
- **Page structure** (Nov 2026): `style.css` `:root` defines `--content-w`, `--gutter`, `--card-pad`, `--card-gap`, `--radius` and `--shadow`; `<main>` is one column and every card (`<section>`, `.lt-card`, `.mg-card`) uses them, so change spacing there, not per page. Forecast posts use the same cards (`posts/post-style.css` sets no spacing of its own: the header, lead photo, contents list, `details.post-section` blocks and safety note are all cards). Tool-page heroes (`.hero`) keep tight padding on purpose for the viewers; `.PlotTitle` scales with `clamp()`. The same block holds the shared colors (`--navy`, `--blue`, `--muted`) and `--text-min`: use them, and move other repeated values there as you touch them. `docs/DESIGN.md` describes the look.
- **Area pages** (Nov 2026): `tools/<slug>.html` for the nine areas in `_data/area_pages.yml` (layout `_layouts/area.html`, charts filled by `assets/area-page.js`, listed in the "Areas We Cover" nav menu and `areas.html`). Each shows the snowfall and precipitation plumes (`CMWPlume.chartSvg` in `assets/post-plume-map.js`, from `assets/data/plume_live.json`, written by `scripts/plume_live.py` in `model_data.yml`), NBM cloud cover (`assets/nbm-cloud-chart.js`, also used by the precipitation tools page), and the point-forecast meteogram pinned to the site (`data-site` on `#mt`). A post can add `area_notes: {<slug>: "text"}` to its front matter to fill that area's "Latest forecast" box. The old redirect stubs at these URLs were replaced, since they were already indexed by Google. Mt. Adams and Mt. St. Helens still redirect to the conditions map.
- Top-level pages (`about.html`, `model-tools.html`, `evaluation.html`, `sitemap-page.html`, `tools/*.html`, `index.html`) are Jekyll pages: front matter (`layout`, `title`, `description`, etc.) + body content only.
- `assets/images/YYYYMMDD_fx/`: figures for each week's post (folder date matches the post date). `assets/images/satellite/`, `gfs_dgz_F48.png`, `assets/data/radiosonde_history.json`: auto-generated by workflows — do not hand-edit. The history JSON lives under `assets/` (not `data/`, which is excluded from the build) specifically so it's servable to the client for the trend chart on `tools/radiosonde.html`; see `scripts/collect_radiosonde_history.py` and the `observations.yml` workflow.
- `tools/model-tools-current-weather.html` is now only a redirect to the live conditions map (the old current-weather table and its hourly bot were removed). `scripts/collect_weather_data.py` is retired and kept only for its station mapping.
- **Secrets:** never commit tokens. The Synoptic token is the `SYNOPTIC_TOKEN` repository secret (Settings > Secrets and variables > Actions); `collect_live_conditions.py` reads it from the environment and exits if it is missing. To run them locally, set the variable first. Workflows declare `permissions: contents: write` explicitly. CDN scripts and stylesheets carry `integrity` hashes; if you change a CDN version, recompute the hash (`openssl dgst -sha384 -binary FILE | openssl base64 -A`). Links that open a new tab need `rel="noopener noreferrer"`.
- `data/`, `scripts/`, `cascade_weather_app/`: excluded from the Jekyll build entirely (Python/Flutter inputs, not served).
- PWA: `manifest.json`, `service-worker.js`. Bump the cache version in `service-worker.js` if cached assets change. Always network first. Pages people have opened (last 40) are kept as an offline copy, also shown when the network has not answered after 4 seconds, always with a dated "Saved copy" bar (`labelled()`). Data files never take that 4-second shortcut.
- `sitemap.xml` is now generated at build time by the `jekyll-sitemap` plugin — it is **not** a source file and must not be hand-edited or committed; `scripts/generate_sitemap.py` and its workflow were removed.
- **Sign-up pop-up**: `_includes/mailchimp.html` loads Mailchimp only on a visitor's second page or after 45 seconds, then not for 60 days (Mailchimp's own settings show it on every visit). `?signup=test` shows it right away.
- **Privacy page**: `privacy.html`, linked in the footer. Update it when a service that collects anything is added or removed.
- **App tip**: `_includes/app-tip.html` shows phone visitors once how to put the site on their home screen; closing it is remembered for good (localStorage `cmw-app-tip`). It skips any visit where the sign-up pop-up is due, so it reads `cmw-signup-next`. `?app=iphone` or `?app=android` shows it right away.

## Notes loaded only when needed

`.claude/rules/` holds the detail, and each file loads by itself when you work on files it names: `evaluation.md`, `in-house-models.md`, `viewers.md`, `live-data.md`. Add new detail there, not here. Read `docs/DESIGN.md` before any visible change.

## Checking a change

- `python scripts/check_site.py --quick` (build, links, alt text, and that no post loads over 1 MB of images up front; under a minute) after any edit to pages, posts or includes.
- For a visible change: `--baseline` first, make the change, then run it again (about 2 minutes, or name pages with `--only home,post`) and look at the images it lists as changed. Do not call a visible change done before this passes.
- Outside hosts are blocked in those screenshots, so check the forecast tools and satellite loop in a real browser too.

## Working style

Opus 5.6 for planning, unfamiliar code and hard bugs; Sonnet 5.6 for routine edits; medium effort for both. Make the smallest change that does the job, and show before and after pictures of anything visible.

## How things connect

- The homepage "Latest Forecast" card and `posts/archive.html` ("Previous Forecasts", a year/month selector over every post) are both driven by `site.posts` (Liquid), sorted newest-first automatically by Jekyll. There is no `latest-post-summary.html` anymore and no client-side fetch/probe JS for posts — publishing a new post file is the only step needed to update both.
- Post `<title>`: a post's `seo_title` front matter is used if present; otherwise `head.html` builds "Washington Cascades Weekend Ski Forecast: <forecast_period>" (year added if missing). `title` is only the visible heading. Write each post's `description` with the area names, since that is the Google snippet.
- `_includes/head.html` appends " | Cascade Mountain Weather" to post `<title>`/og:title automatically (posts' front matter `title` is just the plain heading text, matching what shows in the post header/archive/recent-posts list).

## Local preview

Ruby/Jekyll are installed locally. From the repo root: `jekyll build` (or `bundle exec jekyll build` using the checked-in `Gemfile`) to build into `_site/` (gitignored), or `jekyll serve` to preview at `http://localhost:4000` with live reload. Always do this before pushing a structural/layout change — GitHub Pages' build environment is otherwise the first place a Liquid error would surface.

## Git and workflow

- Remotes: `origin` = cascade-mountain-weather.github.io, `upstream` = Cascski-Alpine-Insights. Default branch is `main`. Danny works on branch `danny` (a `clinton` branch also exists) and merges via PR into `main`.
- **Failing jobs:** `job_alerts.yml` (`scripts/check_jobs.py`) opens an issue labeled `job-failing` when a job keeps failing and closes it when it recovers. `map_check.yml` tests the outside map sources weekly. The model-data job has no schedule of its own: something outside the repo starts it every 6 hours.
- Bots push constantly to `main` ("Update weather data [skip ci]", "Update GFS plot", "Update satellite looper assets"). Expect `git pull --rebase` before pushing, and never hand-resolve conflicts in the auto-generated files by editing them, just take the bot's version.
- Commit messages are short and lowercase-ish (e.g. "posting this week's forecast", "update latest post").

## Conventions and gotchas

- Forecast posts are written in an informal, humorous voice with an emoji-laden tagline. When editing post prose, preserve Danny's voice and never invent forecast numbers, model output, or observations. Ask for them.
- The README, QUICK-GUIDE, and EVALUATION-GUIDE predate the Jekyll migration and describe the old structure (raw HTML posts, manual archive/homepage edits, `Dawg-Winter-Weather-Blog` repo name). Trust this file and the code over them until they're rewritten.
- Image files in `assets/images/*_fx/` are large (up to several MB). Never re-encode or delete the originals. `python scripts/web_figures.py _posts/<post>.html` makes the smaller copies a post shows (in `web/`) and links the original for the enlarged view.
- Paths contain spaces (`OneDrive - UW`), so quote them in shell commands. Shell is PowerShell on Windows, with Git Bash also available; Bash invocations in this OneDrive-synced folder can take ~90s to start (first-run/AV scan), not a hang — give commands time before assuming they're stuck.
- `_includes/lightbox.html` (wired into all three layouts) gives click-to-enlarge/swipe-through behavior to `<img>` tags, but it's opt-in via class: add `PlotFormat` (the existing convention for post/tools-page figures), `SynopticPlot` (synoptic tools page), or the generic `lightbox-img` class to any new image that should get it. See `assets/lightbox.js`.

## Skills in this repo

- `/new-forecast-post`: scaffold a weekly post as a new `_posts/` file from the template.
- `/run-evaluation`: score the latest weekend and refresh the evaluation page data.
- `/instagram-post`: the week's Instagram slides, caption and script from the forecast post, the Monday recap map, or a storm alert (`scripts/instagram_slides.py`, words in `data/instagram/`).
- `/site-check`: sanity-check front matter, leftover template markers, and image references before pushing; optionally run a Jekyll build to catch Liquid errors.
