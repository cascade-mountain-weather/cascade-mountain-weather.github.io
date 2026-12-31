---
name: site-check
description: Sanity-check the site before pushing - a Jekyll build, leftover template markers, front matter, and missing image files. Use after editing posts, layouts, includes, or the homepage.
---

# Pre-push site check

Read-only unless the user asks for fixes.

1. **Run the check**: `python scripts/check_site.py --quick` covers the Jekyll build, broken links and images (case included), missing alt text and structured data. After a visible change run it without `--quick` too (see CLAUDE.md).
2. **Changed files**: `git status` and `git diff --stat` against `main`.
3. **Front matter**: for any new/changed file in `_posts/` or a top-level page, confirm required fields are present (posts: `title`, `tagline`, `summary`, `forecast_period`; pages: at least `layout` and `title`).
4. **Leftover markers**: grep `_posts/`, `posts/TEMPLATE-post.html`, and top-level `*.html` for `[UPDATE` and `TODO`.
   A post with `published: false` is a draft and will not show on the site.
5. **Figures**: a new post should have been through `python scripts/web_figures.py _posts/<post>` (the post editor's Finish button does this); commit the `web/` copies and the originals.
6. **Rendered output**: for a changed post, check `_site/posts/<file>` (after building) actually shows the new content, and that it appears in the rendered `_site/index.html` Latest Forecast card and `_site/posts/archive.html`.
7. **Canonical/date consistency**: the post's filename date, its rendered `<title>`, and its forecast_period text should agree.
8. **Large files**: flag any newly added image over roughly 5 MB.
9. Ignore bot-generated files (`assets/images/satellite/`, `gfs_dgz_F48.png`, most of `assets/data/`) and build output (`_site/`, gitignored) — these are never hand-edited or reviewed as source changes.

Summarize as a short pass/fail list with file paths.
