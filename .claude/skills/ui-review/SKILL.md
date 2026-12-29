---
name: ui-review
description: Review a visible change to the site for accessibility, phone use, speed and fit with the existing look. Use after changing a page, style, layout or viewer, or when asked to review the design.
---

# UI review

Review the changed pages only, unless asked for the whole site. Report; do not fix unless asked.

1. Read `docs/DESIGN.md`. It decides matters of style.
2. Run `python scripts/check_site.py --details` (needs a baseline from before the change) and open each image it lists as changed, phone and desktop. For a tool page, also open it in a real browser: the check blocks outside images.
3. Go through the list on what changed:
   - **Looks like the site:** same cards, spacing, colors and viewer. No new font, one-off color or second way to do something that exists.
   - **Readable:** contrast 4.5:1 in every state (rest, hover, focus, selected, disabled); nothing under 12 px; the main point visible without scrolling on a phone.
   - **Keyboard:** Tab reaches everything in a sensible order with a visible outline; Escape closes menus and overlays and puts focus back; no focus left in something hidden.
   - **Screen reader:** a real `<button>`, `<a>` or `<label>` before any ARIA; one `<h1>` and headings in order; alt text says what the figure shows, or is empty if it is decoration.
   - **Honest states:** loading, empty, failed, and out-of-date data each say so in plain words. Avalanche ratings fail closed.
   - **Speed:** images are web-sized with width and height, lazy below the first screen; no new library for something small.
   - **Words:** short, active, no jargon a skier would not know, buttons named for what they do.
4. Report at most ten findings, worst first: what is wrong, where (`file:line`), who it affects, the smallest fix. Say what you checked and what you could not. If it is fine, say so in one line.

Checklist ideas adapted from Addy Osmani's frontend-ui-engineering skill (MIT) and Anthropic's frontend-design skill (Apache-2.0).
