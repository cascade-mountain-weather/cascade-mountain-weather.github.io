---
name: new-forecast-post
description: Scaffold the weekly weekend forecast post as a new _posts/ file from posts/TEMPLATE-post.html, using Jekyll front matter. Use when starting or publishing a new Thursday forecast.
---

# New weekly forecast post

Ask the user for anything not already provided: the post date (default: the coming Thursday), the tagline, a 1-2 sentence summary, and the figure files. Never invent forecast content, numbers, or model output.

**First choice: the post editor.** If the user wants to write it themselves, tell them to run `python scripts/post_editor.py` (it creates the draft, outline and figure folder). To scaffold or fill in a post for them, use `posts/TEMPLATE-post.md`, saved as `_posts/YYYY-MM-DD-weekend-forecast.md`: keep `format: simple`, the `{#id}` after each heading and the winners `<div>` lines, so the editor can still open it. The layout adds everything else. Remove `published: false` only when the post is finished. The steps below apply to both formats, with `.md` for `.html`; `posts/TEMPLATE-post.html` is the older fallback.

## Steps

1. **Pick the date** `YYYY-MM-DD` and confirm `_posts/YYYY-MM-DD-weekend-forecast.html` does not already exist.
2. **Copy the template**: `posts/TEMPLATE-post.html` to `_posts/YYYY-MM-DD-weekend-forecast.html`. The date in the filename becomes the post's date and its URL segment — Jekyll's permalink config keeps the historical scheme `/posts/YYYY-MM-DD-weekend-forecast.html`. Use the most recent existing file in `_posts/` as a structural reference for section order and markup.
3. **Fill front matter**: `title` (plain text, no " | Cascade Mountain Weather" suffix, the layout adds it), `summary` (written once; the Summary box, homepage hero and area pages all use it), the `[UPDATE` hook inside `description`, `forecast_period` (just the date range, e.g. `"18-19 April 2026"`) and `forecaster`. `tagline`, `subtitle`, `seo_title` and `area_notes` are optional. Delete the template's header comment, and copy `data/outlines/TEMPLATE-outline.txt` to `data/outlines/YYYYMMDD.txt` with an `assets/images/YYYYMMDD_fx/candidates/` folder. If the outline is filled in, write from it. List any remaining `[UPDATE` markers rather than guessing content.
4. **Figures**: images live in `assets/images/YYYYMMDD_fx/` (folder date = post date, no dashes). Reference them from the post body as `../assets/images/YYYYMMDD_fx/<file>` (posts render one path segment deep, same as before). Draft one sentence of `alt` text per figure from its caption and what is plainly visible in it (what it shows, not a forecast of your own), and show the user the wording. When the figures are final, run `python scripts/web_figures.py _posts/<post>.html` for the smaller web copies. If the folder is missing, ask where the images are; do not fabricate paths.
5. **No manual wiring needed**: the homepage "Latest Forecast" card and `posts/archive.html` (Previous Forecasts) both read `site.posts` automatically — adding the file is the only step. Do not touch `index.html` or `posts/archive.html`.
6. **Preview before finishing**: run `jekyll build` (or `jekyll serve`) from the repo root and check the new post renders, plus that it now appears as the homepage Latest Forecast card and in its month on the Previous Forecasts page.
7. **Verify**: run the `/site-check` steps for the new post (image files exist, no leftover `[UPDATE`).
8. **Do not commit or push** unless asked. When asked, note that bots push to `main` often, so `git pull --rebase` first. Commit style: short, e.g. `posting this week's forecast`.

Evaluation is a separate step after the forecast period; see `/run-evaluation`. Save the NBM snapshot (`scripts/nbm_snapshot.py`) when you write the forecast.
