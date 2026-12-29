---
name: instagram-post
description: Make the week's Instagram slides, caption and voice-over script from the Thursday forecast post, the Monday "How did we do?" map, or a storm alert Story. Use after publishing a forecast, after the weekend is scored, or when the user wants a storm alert.
---

# Instagram post

One Reel a week from the forecast post. Everything is uploaded by hand: never post, schedule or message on Instagram.

## Thursday: the forecast Reel

1. Read the newest post in `_posts/` and `assets/images/YYYYMMDD_fx/ours.json`. If the post is missing, still has `[UPDATE`, or `ours.json` has no totals, stop and say so.
2. Copy `data/instagram/TEMPLATE.yml` to `data/instagram/YYYY-MM-DD.yml` (the post's date) and fill it in from the post, in Danny's voice. Use only numbers, places and claims the post makes. If the post's text and `ours.json` disagree, or cover different hours, tell the user before going on.
   - Pick one figure, two at most, that a phone viewer gets in 4 seconds: one message, few labels. Crop out headers and color bars you don't need. Skip dense four-panel charts.
   - Never put an avalanche rating or danger level in a slide, caption or script; point to NWAC.us.
   - Ask for a new ski clip (best: vertical, 6 seconds or more) or photo each week and save it in `data/instagram/photos/` (git-ignored, so originals never reach the public site); `photo: newest` picks up whichever arrived last (tell the user which file it chose). A clip makes slides 1 and 5 silent .mp4 files; check a frame of each for washed-out color, which iPhone HDR clips can cause. Use the user's own, or one they have permission to use. With none, leave `photo:` empty for the navy background.
   - Script: 60 to 65 words, short sentences, same order as the slides.
3. Run `python scripts/instagram_slides.py YYYY-MM-DD` and fix anything it warns about.
4. Look at every slide yourself: cut-off words, covered dots on the map, unreadable figures. Then show the user the words, the caption and the folder path, and wait for corrections.
5. Give the upload steps below.

## Monday: "How did we do?"

After the "Weekly forecast evaluation" workflow has run and been pulled: `python scripts/instagram_slides.py YYYY-MM-DD --recap` (the Thursday date). Each zone reads Too high (we forecast more than fell), Too low, or Just right (inside our range, or within 1 inch or 10% of it: the evaluation page's hit rule). Talk about the forecast being too high or too low, never about missing "by" the amount that fell. Post it as a Story; make it a Reel only for a great hit or a funny miss. Own the misses plainly.

## Storm alert Story

Worth one when the user forecasts: 6 inches or more of new snow, a Puget Sound convergence zone over the mountains, strong winds, or a pattern change (stormy to sunny, or back). Ask for when, where, amounts and confidence; never supply them. Copy `data/instagram/ALERT-TEMPLATE.yml` to `data/instagram/alert-YYYY-MM-DD.yml`, then run the script with `--alert <file>`. The space above the site name is for the link sticker.

## Upload steps to give the user

1. Get the slides to the phone (they are in `data/instagram/out/YYYY-MM-DD/`).
2. Instagram > new Reel > pick the slides in number order. Film yourself or use a ski clip in place of slide 1. Optional: film the snow map part with the green screen effect, using `02_snow-map_7s.png` as the background and standing small in the empty lower right corner; that clip replaces slide 2.
3. Set each slide to the seconds at the end of its file name (`02_snow-map_7s.png` is 7 seconds).
4. Record the voice-over from `script.txt`, turn on captions and check the place names, then add quiet music.
5. Paste `caption.txt`, and pick the snow map or slide 1 as the cover.
6. Share the Reel to Stories with a link sticker to the forecast.

## Notes

- Only the two maps use the forecast-office look (solid header with dates, flat labels, a key). The other slides are centered words on navy or on a photo; the user prefers this mix.
- Slide size, safe areas and the map's card positions are at the top of `scripts/instagram_slides.py`. The terrain is a fixed file, `data/instagram/basemap.png` (`scripts/build_instagram_basemap.py`).
- Commit the `.yml` files; `data/instagram/out/` is git-ignored. Do not commit or push unless asked.
