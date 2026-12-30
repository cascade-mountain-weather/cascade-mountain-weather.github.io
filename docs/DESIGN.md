# Design brief

What the site looks like now, so new work matches it. This overrides the style advice of any installed design skill.

**Who it is for:** Washington skiers checking a forecast, often on a phone, often with weak signal, sometimes with gloves on. The weather is the interest; the page stays out of its way.

## Look
- **Layout:** one column (`--content-w`, 1100 px) of white cards on a pale blue-gray page. Every card uses the same padding, gap, radius and shadow, set in `:root` in `style.css`. Change them there, never per page.
- **Color:** `--navy` for headings and main buttons, `--blue` for links and hover, `--muted` for secondary text, white cards. Amber (`#f59e0b`) means attention or "in development", red means danger or a problem. Color never carries meaning alone: add a word or a symbol.
- **Data colors** belong to the data. Never recolor a model map, and use one color per model across all charts.
- **Type:** the system font. Card headings are navy with a 3 px blue rule; homepage cards use `_includes/card-title.html` (icon, name, and the time the card covers). Nothing under 12 px (`--text-min`).
- **Header:** the Cascades photo with the round logo. The only decorative image on a page.
- **Controls:** white buttons with 8 px corners for choices, filled navy when chosen; a select when there are more than about eight options. Forecast tools and long-term outlooks keep their controls in the viewer's left panel (a panel from the bottom on a phone), and the page's intro text goes below the maps.
- **Maps and loops:** the shared viewer (`assets/model-viewer.js`), always, on the forecast tools, the satellite loop and the long-term outlooks: one to four maps, each with a slim title and its own settings, one clock for all, and every map whole on a laptop screen.
- **Voice:** Danny's posts are informal, funny and use emoji. Tool pages are plain and short, and say what to look for. No emoji in tool controls.

## Rules
- Contrast at least 4.5:1 for text, including hover and selected states.
- Touch targets at least 32 px, 44 px for anything standing alone.
- Works at 390 px wide with no sideways scrolling, except inside a table or map.
- A visible keyboard focus outline (amber). No motion that ignores `prefers-reduced-motion`.
- Show the time in Pacific first with Z beside it, and say when data is old or missing. Never show old values as current.

## Not here
Gradients on text, glass effects, dark mode by default, entrance animations, stock illustrations, big marketing headlines, new fonts, a CSS framework.
