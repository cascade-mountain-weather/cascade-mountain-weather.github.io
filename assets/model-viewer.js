// Shared map viewer for the forecast tools, the satellite loop and the long-term outlooks: one to four maps at once.
//
//   CMWViewer.mount(rootEl, { selectors: [...], resolve(state) { ... }, start: [state, ...], old(state, params) { ... } })
//
// Every map has its own state, one value per selector. `selectors` are {key, label, options: [{value, label}] or a function of the
// state}. `resolve(state)` returns the view for one map:
//   { title, hours: [0, 6, ...] | [null], urlFor(run, hour), runs: [Date, ...],
//     runExact: bool, info: { what, how, source, sourceUrl }, fallbackUrl }
// `runs` are candidate model runs, newest first; each map finds its own newest usable run. Single-image products use hours: [null].
// `start` is the set of maps a page opens with (default one). `old` turns a link made before Dec 2026 (layout=compare&vs=...) into
// the state of its second map.
//
// Selectors: the one marked `list: true` (the product) is a dropdown of groups that stay folded; an option can carry `group`,
// `groupNote`, `set` (values for other selectors, so a set of maps can be listed one by one) or `href` (a link out). `within: '<key>'`
// groups the list by another selector (the type), which then has no control of its own. `top: true` (the model, which map of a set)
// shows as buttons, or a dropdown when the labels are long; `short` is a shorter label. Everything else is a dropdown. `hidden: true`
// has no control. The slim title over a map is the product's label and the `top` choices, unless the view gives `name` and `tag`.
//
// One clock: the slider covers every time that any map has. A map without a frame at that time shows its last one and says which
// time it is; after its last frame it fades and says when it ended. Observed maps (`observed: 'text'`) follow the clock only when
// every map is observed; beside a forecast they stay on their newest frame.
//
// Other view options: `clock: true` shows minutes and stamps the time on the image (the satellite loop); `startAtEnd` opens on the
// newest frame; `frameScale` shortens the play delay; `maxWidth` caps the width; `overlay` is an SVG element laid over the image;
// `area` names what the map covers, and maps of the same area and shape zoom and move together; `timeText(hour)` gives
// {main, sub, tick} for frames that are weeks or seasons; `runLabel` and `latestNote` word the line about the run.
//
// Part of a figure: `crop: { w, h, fits(img), parts: [[sx, sy, sw, sh, dx, dy, dw, dh], ...] }` draws those pieces of the source image
// on a w x h canvas. If `fits` says the source has changed its layout, the whole figure is shown instead of a wrong crop.
// Cropped page: `frame: {url, width, height, crop: {x, y, w, h}}` loads another site's page at that size and clips it to the crop box.
//
// Layout: on a wide screen the controls are a panel on the left with an edge to pull, and the maps are the largest size that shows
// every one of them whole. Under 760 px the maps stack, and a map's title opens its controls from the bottom of the screen.
(function () {
    'use strict';

    const PAC = 'America/Los_Angeles', MAX_MAPS = 4, GAP = 8, STRIP = 32, MIN_PANEL = 236, MAX_PANEL = 560, GRIP = 16;
    const fmt = o => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: PAC }, o));
    const fmtPac = fmt({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', timeZoneName: 'short' });
    const fmtPacMin = fmt({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const fmtDay = fmt({ weekday: 'short', month: 'numeric', day: 'numeric' });
    const fmtWd = fmt({ weekday: 'short' }), fmtMd = fmt({ month: 'numeric', day: 'numeric' });
    const fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: PAC });
    const fmtObsDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    const pad = (n, w) => String(n).padStart(w || 2, '0');
    const zulu = d => `${pad(d.getUTCHours())}Z ${DOW[d.getUTCDay()]} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    const pacific = d => fmtPac.format(d).replace(/,/g, '');
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    // "PDT (UTC-7)" or "PST (UTC-8)" for right now, so the explainer is never stale.
    function pacificNow() {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: PAC, timeZoneName: 'short' }).formatToParts(new Date());
        const abbr = (parts.find(p => p.type === 'timeZoneName') || {}).value || 'PT';
        return { abbr, offset: abbr === 'PDT' ? 7 : 8 };
    }

    const loadImage = url => new Promise(resolve => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = url;
    });

    // Whether an image is there, without downloading it: its size is known after the first few KB, and the rest is then cancelled.
    // (Map frames are up to 1.7 MB each, and most of the ones checked here are never shown.)
    const imageExists = url => new Promise(resolve => {
        const im = new Image();
        const done = ok => { clearInterval(poll); im.onload = im.onerror = null; im.src = ''; resolve(ok); };
        const poll = setInterval(() => { if (im.naturalWidth) done(true); }, 30);
        im.onload = () => done(true);
        im.onerror = () => done(false);
        im.src = url;
    });

    // A run counts as usable when at least this share of its frames exist; a run still being posted falls short.
    const MIN_SHARE = 0.75;
    const PREV_MSG = 'The newest run is still incomplete. Loading the previous run…';

    // Which forecast hours of run `r` have a frame (a few requests at a time). A single-image product loads its image in full, since that is the one shown.
    async function probeHours(v, r, hours, stale) {
        const have = new Set();
        let next = 0;
        const worker = async () => {
            while (next < hours.length && !stale()) {
                const h = hours[next++];
                if (await (v.hours.length < 2 ? loadImage : imageExists)(v.urlFor(r, h))) have.add(h);
            }
        };
        await Promise.all(Array.from({ length: Math.min(6, hours.length) }, worker));
        return have;
    }

    // Newest run that looks complete; if none does, the fullest run that has any frame.
    // A run with many frames is judged from a sample (first, middle and last forecast hour) instead of every frame:
    // the sources post a run in order, so the last frame existing means the run is whole, and the frames are large
    // (a Utah map is over 1 MB), so asking for all of them just to pick a run made the page slow or time out.
    // Any individual frame that is still missing is dropped when it fails to load (see show()).
    // Single-image products (and views with one candidate run) only need the one frame to exist.
    // Returns { run, have: Set of hours, fellBack } or null.
    const SAMPLE_OVER = 8;
    async function pickRun(v, stale, onFallback) {
        const runs = v.runs || [];
        const hours = v.hours;
        let best = null;
        for (let i = 0; i < runs.length; i++) {
            if (i > 0 && onFallback) onFallback();
            const probeOne = hours.length < 2 || runs.length < 2;
            const first = v.probeHour != null ? v.probeHour : hours[0], last = hours[hours.length - 1];
            const sampled = !probeOne && hours.length > SAMPLE_OVER;
            const want = probeOne ? [first] : sampled ? [...new Set([first, hours[Math.floor(hours.length / 2)], last])] : hours;
            const have = await probeHours(v, runs[i], want, stale);
            if (stale()) return null;
            if (probeOne) {   // a single frame decides the run; if it is missing, try the next older run (do not give up on the first)
                if (have.size) return { run: runs[i], have: new Set(hours), fellBack: i > 0 };
                continue;
            }
            if (sampled) {
                if (have.has(last) && have.has(first)) return { run: runs[i], have: new Set(hours), fellBack: i > 0 };
                // run still being posted: keep it as a fallback, with the frames up to the latest sampled one
                const reach = Math.max(-1, ...[...have].map(h => hours.indexOf(h)));
                if (have.has(first) && (!best || reach > best.reach)) best = { run: runs[i], have: new Set(hours.slice(0, reach + 1)), fellBack: i > 0, reach };
                continue;
            }
            if (have.size / hours.length >= MIN_SHARE) return { run: runs[i], have, fellBack: i > 0 };
            if (have.size && (!best || have.size > best.have.size)) best = { run: runs[i], have, fellBack: i > 0 };
        }
        return best;
    }

    function mount(root, cfg) {
        const optionsOf = (s, st) => (typeof s.options === 'function' ? s.options(st) : s.options);
        const listSel = cfg.selectors.find(s => s.list), parentKeys = new Set(cfg.selectors.map(s => s.within).filter(Boolean));
        // Give every selector a value that exists, in order (later options depend on earlier choices)
        function fix(st) {
            cfg.selectors.forEach(s => {
                const opts = optionsOf(s, st).filter(o => !o.href);
                if (!opts.some(o => o.value === st[s.key])) st[s.key] = opts[0].value;
            });
            return st;
        }

        // ---- the set of maps: from the address (so a view can be shared), else what this device had last, else what the page opens with ----
        const MEM = 'cmw-viewer-maps:' + location.pathname;
        const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } } };
        const hash = new URLSearchParams(location.hash.includes('=') ? location.hash.slice(1) : store.get(MEM) || '');
        const readState = pre => { const st = {}; cfg.selectors.forEach(s => { const v = hash.get(pre + s.key); if (v != null) st[s.key] = v; }); return st; };
        let maps = [];
        const first = readState('');
        if (Object.keys(first).length) {
            maps.push(fix(first));
            for (let i = 2; i <= MAX_MAPS; i++) { const st = readState(i + '.'); if (Object.keys(st).length) maps.push(fix(st)); }
            const second = maps.length === 1 && cfg.old && hash.get('layout') === 'compare' ? cfg.old(maps[0], hash) : null;
            if (second) maps.push(fix(Object.assign({}, maps[0], second)));
        } else maps = (cfg.start || [{}]).map(s => fix(Object.assign({}, s)));

        let sel = 0, one = hash.get('view') === 'one', sheet = false, menu = false, openGroup = -1, undo = [];
        let side = true, panelW = 0;   // panelW 0: the width the maps leave over
        panelW = +store.get('cmw-viewer-panel-width') || 0;
        side = !store.get('cmw-viewer-menu-hidden');

        root.classList.add('mv');
        root.innerHTML = `
            <div class="mv-work">
                <div class="mv-side" role="group" aria-label="Map controls"></div>
                <button type="button" class="mv-grip" role="separator" aria-orientation="vertical" aria-label="Width of the controls. Drag, or use the arrow keys" title="Drag to resize. Double-click to reset."></button>
                <div class="mv-grid"></div>
            </div>
            <div class="mv-foot"></div>
            <div class="mv-sheet" role="group" aria-label="Change this map" hidden></div>
            <button type="button" class="mv-close" hidden>&#10005; Close</button>
            <h2 class="mv-title" aria-live="polite"></h2>
            <details class="mv-info">
                <summary>What this shows</summary>
                <div class="mv-info-body"></div>
            </details>
            <details class="mv-timeguide">
                <summary>Reading the times (Z = UTC)</summary>
                <div class="mv-timeguide-body"></div>
            </details>`;
        const $ = q => root.querySelector(q);
        const work = $('.mv-work'), sideEl = $('.mv-side'), grip = $('.mv-grip'), grid = $('.mv-grid'), foot = $('.mv-foot'), sheetEl = $('.mv-sheet'), closeBtn = $('.mv-close');

        // the player and the view buttons move between the panel, the bar under the maps and the phone layout
        const player = document.createElement('div');
        player.className = 'mv-player';
        player.innerHTML = `
            <div class="mv-controls">
                <button type="button" class="mv-btn mv-prev" aria-label="Previous frame">&#9664;</button>
                <button type="button" class="mv-btn mv-play" aria-label="Play">&#9654;</button>
                <button type="button" class="mv-btn mv-next" aria-label="Next frame">&#9654;</button>
                <button type="button" class="mv-btn mv-speed" aria-label="Playback speed">1×</button>
            </div>
            <div class="mv-when"></div>
            <div class="mv-sliderwrap">
                <input type="range" class="mv-slider" min="0" value="0" step="1" aria-label="Time shown" />
                <div class="mv-days" aria-hidden="true"></div>
            </div>`;
        const P = q => player.querySelector(q);
        const slider = P('.mv-slider'), daysEl = P('.mv-days'), whenEl = P('.mv-when'), playBtn = P('.mv-play'), speedBtn = P('.mv-speed');
        const top = document.createElement('div');
        top.className = 'mv-ctl';

        const phone = () => window.innerWidth < 760;
        const full = () => root.classList.contains('cmw-expanded');
        const single = () => maps.length === 1;
        const oneUp = () => !single() && (one || (full() && phone()));   // expanded on a phone, one map fills the screen
        const visible = () => (oneUp() ? [panes[sel]] : panes);

        // ================================================================ one map
        function makePane() {
            const el = document.createElement('figure');
            el.className = 'mv-pane';
            el.innerHTML = `
                <button type="button" class="mv-strip"></button>
                <div class="mv-stage">
                    <div class="mv-layer"><img class="mv-img" alt="" draggable="false" /><div class="mv-overlay" aria-hidden="true"></div></div>
                    <div class="mv-frame" hidden></div>
                    <div class="mv-stamp" hidden></div>
                    <div class="mv-loading">Loading…</div>
                    <div class="mv-fail" hidden></div>
                </div>`;
            const q = s => el.querySelector(s);
            const img = q('.mv-img'), layer = q('.mv-layer'), overlay = q('.mv-overlay'), stage = q('.mv-stage'), frameBox = q('.mv-frame'), stamp = q('.mv-stamp'), loading = q('.mv-loading'), failEl = q('.mv-fail');
            const canvas = document.createElement('canvas');
            const p = { el, stage, strip: q('.mv-strip'), view: null, key: '', run: null, asp: 1.33, times: new Map(), shown: null, ready: false, failed: false, z: { s: 1, x: 0.5, y: 0.5 }, tok: 0 };

            // load a view: find its newest run and the times it has a frame for
            p.load = function (state) {   // the same choice again joins the load that is under way
                const key = JSON.stringify(state);
                if (key !== p.key) { p.key = key; p.job = p.start(state); }
                return p.job;
            };
            p.start = async function (state) {
                const t = ++p.tok, stale = () => t !== p.tok;
                const v = p.view = cfg.resolve(state);
                p.ready = p.failed = p.fellBack = false;
                p.shown = null; p.run = null; p.times = new Map(); p.z = { s: 1, x: 0.5, y: 0.5 };
                failEl.hidden = true; stamp.hidden = true;
                loading.textContent = 'Loading…'; loading.hidden = false;
                img.classList.add('is-loading');
                overlay.replaceChildren(...(v.overlay ? [v.overlay.cloneNode(true)] : v.crop ? [canvas] : []));
                if (v.crop) p.asp = v.crop.w / v.crop.h;
                if (v.frame) p.asp = v.frame.crop.w / v.frame.crop.h;
                frameBox.hidden = !v.frame; layer.hidden = !!v.frame;
                frameBox.innerHTML = '';   // removing the iframe stops the other page
                if (v.frame) {
                    const f = document.createElement('iframe'), clip = document.createElement('div');
                    f.title = v.title; f.width = v.frame.width; f.height = v.frame.height;
                    f.setAttribute('scrolling', 'no');
                    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
                    f.src = v.frame.url;
                    clip.className = 'mv-frame-clip';
                    clip.appendChild(f); frameBox.appendChild(clip);
                    img.removeAttribute('src');
                    p.ready = true; loading.hidden = true;
                    return;
                }
                let have = new Set(v.hours);
                if (v.runs && v.runs.length) {
                    const pick = await pickRun(v, stale, () => { loading.textContent = PREV_MSG; });
                    if (stale()) return;
                    if (!pick) return p.fail();
                    p.run = pick.run; p.fellBack = pick.fellBack; have = pick.have;
                }
                if (v.hours.length > 1) v.hours.filter(h => have.has(h)).forEach(h => p.times.set(p.run.getTime() + h * 3600e3, h));
                p.ready = true;
            };
            p.fail = function () {
                const v = p.view, link = v.fallbackUrl || (v.info && v.info.sourceUrl);
                p.failed = true; p.ready = false; p.times = new Map();
                failEl.innerHTML = `<p><strong>This image isn't loading right now.</strong></p>
                    <p>The source site may be down, or may have moved this product.</p>
                    ${link ? `<p><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open the source page &rarr;</a></p>` : ''}
                    <p><button type="button" class="mv-b mv-retry">Try again</button></p>`;
                failEl.querySelector('.mv-retry').addEventListener('click', () => { p.key = ''; refresh(); });
                failEl.hidden = false; loading.hidden = true; stamp.hidden = true;
                img.removeAttribute('src'); canvas.hidden = true;
            };
            p.follows = () => p.times.size > 0;
            // the frame for clock time t: the last one at or before it
            p.at = t => {
                const ts = [...p.times.keys()];
                if (!ts.length) return null;
                if (p.view.observed && !clockObserved) return ts[ts.length - 1];
                let best = ts[0];
                for (const x of ts) { if (x <= t) best = x; else break; }
                return best;
            };
            // draw the frame for time t. Resolves to 'missing' when the source does not have it (the caller then rebuilds the clock).
            p.draw = async function (t, quiet, stale) {
                if (!p.ready || p.view.frame) return;
                const v = p.view, valid = p.at(t), h = valid == null ? v.hours[0] : p.times.get(valid), id = valid == null ? 'one' : valid;
                if (p.shown !== id) {
                    if (!quiet) { img.classList.add('is-loading'); loading.textContent = 'Loading…'; loading.hidden = false; }
                    const tok = p.tok, im = await loadImage(v.urlFor(p.run, h));
                    if (tok !== p.tok || stale()) return;
                    if (!im) {
                        if (p.times.size > 1) { p.times.delete(valid); return 'missing'; }
                        p.fail();
                        return 'missing';
                    }
                    paint(im);
                    p.shown = id;
                    img.alt = `${v.title}${h != null ? ', ' + (v.timeText ? v.timeText(h).main : v.observed ? '' : 'forecast hour ' + h) : ''}`;
                }
                loading.hidden = true;
                img.classList.remove('is-loading');
                // say so when this map is not at the time on the clock
                const ts = [...p.times.keys()], last = ts[ts.length - 1];
                const name = x => (v.timeText ? v.timeText(p.times.get(x)).main : v.observed && !v.clock ? fmtObsDay.format(x) : v.clock ? fmtPacMin.format(x).replace(/,/g, '') : pacific(new Date(x)));
                let note = '';
                const pinned = valid != null && v.observed && !clockObserved;
                if (valid != null && !pinned && valid !== t) note = t > last ? `Ends ${name(last)}` : t < ts[0] ? `Starts ${name(ts[0])}` : `Showing ${name(valid)}`;
                else if (pinned) note = `Observed ${name(valid)}`;
                else if (v.clock && valid != null) { const d = new Date(valid); note = `${fmtPacMin.format(d).replace(/,/g, '')} (${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z)`; }
                stamp.textContent = note; stamp.hidden = !note;
                el.classList.toggle('is-out', valid != null && !pinned && t > last);
            };
            // show a loaded frame: the image itself, or only the pieces a `crop` asks for (drawn on `canvas`, over a blank image of that size)
            function paint(im) {
                const crop = p.view.crop, cropped = !!crop && crop.fits(im);
                canvas.hidden = !cropped;
                if (cropped) {
                    canvas.width = crop.w; canvas.height = crop.h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#fff';
                    ctx.fillRect(0, 0, crop.w, crop.h);
                    ctx.imageSmoothingQuality = 'high';
                    crop.parts.forEach(a => ctx.drawImage(im, ...a));
                    img.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${crop.w}" height="${crop.h}"/>`);
                } else img.src = im.src;
                const asp = cropped ? crop.w / crop.h : im.naturalWidth / im.naturalHeight;
                if (asp && Math.abs(asp - p.asp) > 0.005) { p.asp = asp; layout(); }
            }

            // ---- size, zoom and pan. z: scale, and the point of the map (0 to 1) in the middle of the stage ----
            p.size = function (w, h) {
                stage.style.width = w ? w + 'px' : ''; stage.style.height = h + 'px';
                p.place();
            };
            p.box = function () {
                const W = stage.clientWidth, H = stage.clientHeight;
                let w = W, h = W / p.asp;
                if (h > H + 1) { h = H; w = H * p.asp; }
                return { W, H, w, h };
            };
            p.place = function () {
                const f = p.view && p.view.frame;
                if (f) {   // on a phone the chart scrolls sideways instead of shrinking until it cannot be read
                    const k = Math.max(phone() ? 0.6 : 0, stage.clientWidth / f.crop.w), clip = frameBox.firstChild;
                    if (!clip) return;
                    clip.style.width = f.crop.w * k + 'px'; clip.style.height = f.crop.h * k + 'px';
                    clip.firstChild.style.transform = `scale(${k}) translate(${-f.crop.x}px, ${-f.crop.y}px)`;
                    return;
                }
                const b = p.box(), z = p.z;
                const pos = (W, w, c) => { const s = w * z.s; return s <= W + 1 ? (W - s) / 2 : clamp(W / 2 - c * s, W - s, 0); };
                const x = pos(b.W, b.w, z.x), y = pos(b.H, b.h, z.y);
                layer.style.width = b.w + 'px'; layer.style.height = b.h + 'px';
                layer.style.transform = `translate(${x}px, ${y}px) scale(${z.s})`;
                z.x = (b.W / 2 - x) / (b.w * z.s); z.y = (b.H / 2 - y) / (b.h * z.s);
                stage.classList.toggle('is-zoomed', z.s > 1);
            };
            const linkKey = o => (o.view && !o.view.frame && !o.failed ? `${o.view.area || ''}|${o.asp.toFixed(2)}` : null);
            p.sync = function () { const k = linkKey(p); panes.forEach(o => { if (o === p || (k && linkKey(o) === k)) { o.z = Object.assign({}, p.z); o.place(); } }); };
            p.zoom = function (factor, cx, cy) {   // keep the point under (cx, cy) where it is
                const b = p.box(), z = p.z, s = clamp(z.s * factor, 1, 6);
                if (cx == null) { cx = b.W / 2; cy = b.H / 2; }
                const px = z.x + (cx - b.W / 2) / (b.w * z.s), py = z.y + (cy - b.H / 2) / (b.h * z.s);
                p.z = s === 1 ? { s: 1, x: 0.5, y: 0.5 } : { s, x: px - (cx - b.W / 2) / (b.w * s), y: py - (cy - b.H / 2) / (b.h * s) };
                p.sync();
            };
            const local = (x, y) => { const r = stage.getBoundingClientRect(); return [x - r.left, y - r.top]; };
            const pts = new Map();
            let pan = null, pinch = 0, moved = false, swipe = null;
            stage.addEventListener('wheel', e => {
                if (!(e.ctrlKey || e.metaKey) || p.view.frame) return;   // plain scrolling still scrolls the page
                e.preventDefault();
                p.zoom(Math.exp(-e.deltaY * 0.01), ...local(e.clientX, e.clientY));
            }, { passive: false });
            stage.addEventListener('dblclick', e => { if (!p.view.frame && !e.target.closest('.mv-fail')) p.zoom(p.z.s > 1 ? 1e-3 : 2.5, ...local(e.clientX, e.clientY)); });
            stage.addEventListener('pointerdown', e => {
                pts.set(e.pointerId, [e.clientX, e.clientY]);
                moved = false;
                if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); pan = null; swipe = null; }
                else if (p.z.s > 1) { pan = [e.clientX, e.clientY]; try { stage.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ } }
                else swipe = e.pointerType === 'touch' ? e.clientX : null;
            });
            stage.addEventListener('pointermove', e => {
                if (!pts.has(e.pointerId)) return;
                pts.set(e.pointerId, [e.clientX, e.clientY]);
                if (pts.size === 2 && pinch) {
                    const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
                    p.zoom(d / pinch, ...local((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
                    pinch = d; moved = true;
                } else if (pan) {
                    const b = p.box(), dx = e.clientX - pan[0], dy = e.clientY - pan[1];
                    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
                    p.z.x -= dx / (b.w * p.z.s); p.z.y -= dy / (b.h * p.z.s);
                    pan = [e.clientX, e.clientY];
                    p.place(); p.sync();
                }
            });
            const end = e => {
                if (e.type === 'pointerup' && swipe != null && pts.size === 1) {   // swipe: left = next, right = previous (zoomed, a drag moves the map)
                    const dx = e.clientX - swipe;
                    if (Math.abs(dx) > 50) { moved = true; step(dx < 0 ? 1 : -1); }
                }
                pts.delete(e.pointerId);
                if (pts.size < 2) pinch = 0;
                if (!pts.size) { pan = null; swipe = null; }
            };
            stage.addEventListener('pointerup', end);
            stage.addEventListener('pointercancel', end);
            // a tap picks the map; on a phone it fills the screen
            stage.addEventListener('click', e => {
                if (moved || e.target.closest('button, a')) return;
                const i = panes.indexOf(p), was = sel;
                if (phone()) { if (!full() && !p.view.frame) { sel = i; setFull(true); } return; }
                sel = i;
                if (was !== i) { menu = false; render(); }
            });
            return p;
        }
        let panes = maps.map(makePane);
        panes.forEach(p => grid.appendChild(p.el));

        // ================================================================ the clock
        let tl = [], t = null, picked = false, clockObserved = false, gen = 0, loads = 0, playing = false, timer = null, speedI = 0, played = false, saverAsked = false;
        const speeds = [1000, 500, 250];
        function buildClock(dir) {
            const f = panes.filter(p => p.follows()), fc = f.filter(p => !p.view.observed);
            clockObserved = !fc.length && f.length > 0;
            const src = fc.length ? fc : f, set = new Set();
            src.forEach(p => p.times.forEach((h, k) => set.add(k)));
            tl = [...set].sort((a, b) => a - b);
            if (!tl.length) { t = null; return; }
            if (!picked || t < tl[0] || t > tl[tl.length - 1]) {
                const from = Math.max(...src.map(p => Math.min(...p.times.keys())));   // open at the first time that every map has
                t = src.some(p => p.view.startAtEnd) ? tl[tl.length - 1] : tl.find(x => x >= from);
            }
            else if (!set.has(t)) t = dir < 0 ? [...tl].reverse().find(x => x <= t) : tl.find(x => x >= t);
        }
        const lead = () => { const a = panes[sel]; return a.follows() ? a : panes.find(p => p.follows() && (clockObserved || !p.view.observed)); };   // the map that names the time

        async function show(dir, quiet) {
            const g = ++gen, stale = () => g !== gen;
            for (;;) {
                const draws = (quiet || phone() ? visible() : panes).map(p => p.draw(t, quiet, stale));   // hidden maps are kept up to date too, so flipping is instant (not on a phone, to save data)
                renderTime();
                const missing = (await Promise.all(draws)).includes('missing');
                if (stale()) return false;
                if (!missing) break;
                buildClock(dir || 1); renderDays();
            }
            renderTime();
            return true;
        }
        function step(d) {
            stop();
            if (tl.length < 2) return;
            picked = true;
            t = tl[(tl.indexOf(t) + d + tl.length) % tl.length];
            show(d);
        }
        function stop() {
            playing = false;
            clearTimeout(timer);
            playBtn.innerHTML = '&#9654;';
            playBtn.setAttribute('aria-label', 'Play');
        }
        function play() {
            if (playing) return stop();
            const net = navigator.connection;
            if (net && net.saveData && !played && !saverAsked) { saverAsked = true; return renderTime(); }   // the phone's data saver is on: ask once
            played = true;
            playing = picked = true;
            playBtn.innerHTML = '&#10074;&#10074;';
            playBtn.setAttribute('aria-label', 'Pause');
            const tick = async () => {
                if (!playing || tl.length < 2) return stop();
                t = tl[(tl.indexOf(t) + 1) % tl.length];
                const l = lead(), wait = speeds[speedI] * ((l && l.view.frameScale) || 1);
                if (await show(1, true) && playing) timer = setTimeout(tick, wait);
            };
            tick();
        }

        function renderTime() {
            const a = panes[sel], v = a.view, l = lead(), multi = tl.length > 1, lines = [];
            player.classList.toggle('mv-still', !multi);
            slider.max = Math.max(0, tl.length - 1);
            slider.value = Math.max(0, tl.indexOf(t));
            if (multi && l) {
                const d = new Date(t), h = l.times.get(t);
                let main = pacific(d), sub = zulu(d);
                if (l.view.timeText && h != null) ({ main, sub } = l.view.timeText(h));
                else if (l.view.clock) { main = fmtPacMin.format(d).replace(/,/g, ''); sub = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`; }
                else if (l.view.observed) { main = fmtObsDay.format(d); sub = ''; }
                lines.push(`<div class="mv-valid"><strong>${esc(main)}</strong> <span class="mv-z">${esc(sub || '')}</span></div>`);
                slider.setAttribute('aria-valuetext', main);
            }
            // the run behind the selected map
            const who = single() ? '' : `Map ${sel + 1}: `, at = a.follows() ? a.times.get(a.at(t)) : null, runName = (v && v.runLabel) || 'Model run';
            if (v && a.failed) lines.push(`<div class="mv-run">${who}not available right now.</div>`);
            else if (v && a.follows() && v.observed) lines.push(`<div class="mv-run">${who}${esc(v.observed)}</div>`);
            else if (v && a.run && v.runText) lines.push(`<div class="mv-run">${who}${esc(v.runText)}</div>`);
            else if (v && a.run) lines.push(`<div class="mv-run">${who}${esc(who ? runName.toLowerCase() : runName)} ${esc(zulu(a.run))} (${esc(pacific(a.run))})${at != null ? `, hour ${at}` : ''}${v.runExact ? '' : ', estimated: the image file does not say which run it is'}</div>`);
            else if (v && a.ready) lines.push(`<div class="mv-run">${who}${esc(v.latestNote || 'Always the most recent run available. The image itself carries the run and valid times.')}</div>`);
            if (a.fellBack) lines.push('<div class="mv-run">Previous run: the newest is still being posted.</div>');
            // a loop is many large images: say so on a phone before the first play. Utah's maps average about 1.6 MB; other sources vary.
            if (saverAsked && !played) lines.push(`<div class="mv-run"><strong>Data saver is on.</strong> Playing downloads ${tl.length} maps. Tap play again to go ahead.</div>`);
            else if (phone() && !played && l && tl.length >= 12) {
                const mb = l.run && /weather\.utah\.edu/.test(l.view.urlFor(l.run, l.view.hours[0])) ? `, about ${Math.round(tl.length * 1.6)} MB` : '';
                lines.push(`<div class="mv-run">Playing downloads ${tl.length} maps${mb}.</div>`);
            }
            whenEl.innerHTML = lines.join('');
        }

        function renderDays() {
            const n = tl.length - 1, l = lead(), text = l && l.view.timeText, span = n > 0 ? tl[n] - tl[0] : 0;
            daysEl.innerHTML = '';
            const labeled = l && n > 0 && (text || span >= 864e5);   // a loop of a few hours needs none
            daysEl.parentNode.classList.toggle('has-days', !!labeled);
            if (!labeled) return;
            const width = daysEl.parentNode.clientWidth || 200;
            let prev = null, lastX = -1e9;
            tl.forEach((x, i) => {
                const h = l.times.get(x), key = text ? (h == null ? null : text(h).tick) : fmtDayKey.format(x);
                if (key == null || key === prev) return;
                prev = key;
                const px = i / n * width;
                if (px - lastX < 38 || px > width - 24 && i < n) return;   // skip a label that would crowd the previous one or run off the end
                if (px > width - 24) return;
                lastX = px;
                const s = document.createElement('span');
                s.style.left = (i / n * 100) + '%';
                s.textContent = text ? key : (span > 16 * 864e5 ? fmtMd : fmtWd).format(x);
                s.title = fmtDay.format(x);
                daysEl.appendChild(s);
            });
        }

        // ================================================================ the controls
        const btn = (a, label, c, x) => `<button type="button" class="${c || 'mv-b'}" data-do="${esc(a)}" ${x || ''}>${label}</button>`;
        const on = b => `aria-pressed="${!!b}"`;
        const isOn = (o, st) => o.value === st[listSel.key] && (!o.head || o.head === st[listSel.within]) && Object.entries(o.set || {}).every(([k, v]) => st[k] === v);
        // the product list as [{label, note, opts}], one entry per group
        function groupsOf(st) {
            const parent = listSel.within && cfg.selectors.find(x => x.key === listSel.within);
            let opts = optionsOf(listSel, st);
            if (parent) opts = optionsOf(parent, st).flatMap(h => optionsOf(listSel, Object.assign({}, st, { [listSel.within]: h.value })).map(o => Object.assign({}, o, { group: h.label, head: h.value })));
            const out = [];
            opts.forEach(o => {
                let g = out.find(x => x.label === (o.group || ''));
                if (!g) out.push(g = { label: o.group || '', note: o.groupNote || '', opts: [] });
                g.opts.push(o);
            });
            return out;
        }
        const extras = st => cfg.selectors.filter(s => s !== listSel && !s.hidden && !parentKeys.has(s.key)).map(s => ({ s, opts: optionsOf(s, st) })).filter(x => x.opts.length > 1 || x.s.alwaysShow);
        function nameOf(i) {
            const st = maps[i], v = panes[i].view || {}, o = groupsOf(st).flatMap(g => g.opts).find(x => !x.href && isOn(x, st));
            const tags = extras(st).filter(x => x.s.top).map(x => x.opts.find(y => y.value === st[x.s.key])).filter(Boolean).map(y => y.short || y.label);
            return { name: v.name || (o ? o.label : v.title), tag: v.tag != null ? v.tag : tags.join(', ') };
        }
        const label = i => { const n = nameOf(i); return n.name + (n.tag ? ', ' + n.tag : ''); };

        function ctlHtml() {
            const big = full() && phone();   // one map over the whole phone: only the numbers, beside the Close button
            const nums = !phone() || oneUp() ? `<div class="mv-nums" role="group" aria-label="Choose a map">${single() ? '' : maps.map((m, i) => btn('num:' + i, i + 1, 'mv-num', `${on(sel === i)} aria-label="Map ${i + 1}, ${esc(label(i))}" title="${esc(label(i))}"`)).join('')}${maps.length < MAX_MAPS && !big ? btn('add', single() ? '+ Add a map' : '+', single() ? 'mv-b' : 'mv-num', 'aria-label="Add a map to compare" title="Add a map to compare"') : ''}</div>` : '';
            const views = single() || big ? '' : `<div class="mv-seg" role="group" aria-label="View">${btn('view:grid', 'All maps', 'mv-b', on(!one))}${btn('view:one', 'One at a time', 'mv-b', on(one))}</div>`;
            const zoom = phone() ? '' : `<div class="mv-seg" role="group" aria-label="Zoom">${btn('zoom:out', '&minus;', 'mv-b', 'aria-label="Zoom out"')}${btn('zoom:fit', 'Fit', 'mv-b', 'aria-label="Show the whole map"')}${btn('zoom:in', '+', 'mv-b', 'aria-label="Zoom in"')}</div>`;
            return `${views}${nums}${undo.length && !big ? btn('undo', 'Undo') : ''}${zoom}${phone() ? '' : btn('full', full() ? 'Exit full screen' : 'Full screen', 'mv-b mv-zfull', on(full()))}${!phone() && canHide ? btn('side', side ? 'Hide' : 'Controls', 'mv-b', `aria-expanded="${side}" aria-label="${side ? 'Hide the controls' : 'Show the controls'}"`) : ''}`;
        }
        // the choices for one map: the product dropdown, then the rest
        function pickHtml(i, flat) {
            const st = maps[i], groups = groupsOf(st), many = groups.length > 1;
            const item = o => (o.href ? `<a class="mv-li mv-chip-link" href="${esc(o.href)}" target="_blank" rel="noopener noreferrer">${esc(o.label)}</a>` : btn('pick:' + JSON.stringify([o.head || null, o.value, o.set || null]), esc(o.label), 'mv-li', on(isOn(o, st))));
            const open = menu || flat;
            const list = `<div class="mv-menu">${groups.map((g, n) => (many ? btn('group:' + n, `<span>${esc(g.label)}${g.note ? `<small>${esc(g.note)}</small>` : ''}</span>`, 'mv-gr' + (g.opts.some(o => !o.href && isOn(o, st)) ? ' is-now' : ''), `aria-expanded="${openGroup === n}"`) : '') + (!many || openGroup === n ? g.opts.map(item).join('') : '')).join('')}</div>`;
            const chosen = groups.flatMap(g => g.opts).find(o => !o.href && isOn(o, st));
            const lab = (s, id) => `<span class="mv-label" id="${id}">${esc(typeof s.label === 'function' ? s.label(st) : s.label)}</span>`;
            const ctl = ({ s, opts }) => {
                const id = 'mvl-' + s.key, asSelect = !s.top || opts.map(o => o.short || o.label).join('').length > 90;
                return lab(s, id) + (asSelect
                    ? `<select class="mv-select" data-pick="${esc(s.key)}" id="mvs-${s.key}" aria-labelledby="${id}">${opts.map(o => `<option value="${esc(o.value)}"${o.value === st[s.key] ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
                    : `<div class="mv-mods" role="group" aria-labelledby="${id}">${opts.map(o => btn(`set:${s.key}=${o.value}`, esc(o.short || o.label), 'mv-mod', `${on(o.value === st[s.key])}${o.short ? ` title="${esc(o.label)}"` : ''}`)).join('')}</div>`);
            };
            const xs = extras(st), before = xs.filter(x => x.s.first), after = xs.filter(x => !x.s.first);
            return before.map(ctl).join('') + lab(listSel, 'mvl-list') + btn('menu', `<span>${esc(chosen ? chosen.label : nameOf(i).name)}</span>`, 'mv-dd', `aria-expanded="${open}" aria-describedby="mvl-list"`) + (open ? list : '') + after.map(ctl).join('');
        }

        let canHide = false, want = '';   // want: the control that gets the keyboard focus after the next redraw
        function render() {
            const act = document.activeElement, keep = want || (root.contains(act) && (act.dataset.do || act.dataset.pick)) || '';
            want = '';
            const ph = phone(), sc = root.querySelector('.mv-sc'), scTop = sc ? sc.scrollTop : 0, shTop = sheetEl.scrollTop;
            if (sel >= maps.length) sel = maps.length - 1;
            root.classList.toggle('mv-phone', ph);
            root.classList.toggle('mv-single', single());
            if (ph) sideEl.hidden = grip.hidden = true;
            panes.forEach((p, i) => {
                const n = nameOf(i), up = oneUp();
                p.el.hidden = up && i !== sel;
                p.el.classList.toggle('is-sel', !single() && !up && i === sel && (!ph || sheet));
                p.strip.dataset.do = 'open:' + i;
                p.strip.title = p.view ? p.view.title : '';
                p.strip.innerHTML = `${single() ? '' : `<span class="mv-n">${i + 1}</span>`}<b>${esc(n.name)}</b><i>${esc(n.tag)}</i>${ph ? '<span class="mv-chg">Change</span>' : ''}`;
            });
            layout();   // decides whether hiding the panel helps
            top.innerHTML = ctlHtml();
            const showSide = !ph && (side || !canHide);
            if (ph) {
                sideEl.innerHTML = '';
                if (top.parentNode !== root || top.nextSibling !== work) root.insertBefore(top, work);
                foot.replaceChildren(player);
                if (!full() && maps.length < MAX_MAPS && !oneUp()) grid.appendChild(addTile); else addTile.remove();
            } else {
                addTile.remove();
                if (showSide) {
                    sideEl.innerHTML = `<div class="mv-head"><strong>${single() ? 'Choose a map' : 'Map ' + (sel + 1)}</strong>${single() ? '' : btn('rm:' + sel, 'Remove')}</div><div class="mv-sc">${pickHtml(sel)}</div>`;
                    sideEl.prepend(top); sideEl.append(player);
                    sideEl.querySelector('.mv-sc').scrollTop = scTop;
                    foot.replaceChildren();
                } else { sideEl.innerHTML = ''; foot.replaceChildren(player, top); }
            }
            const wasOpen = !sheetEl.hidden;
            sheetEl.hidden = !(ph && sheet);
            root.classList.toggle('mv-sheet-open', ph && sheet);
            sheetEl.innerHTML = ph && sheet ? `<div class="mv-sheet-top"><div class="mv-head"><strong>${single() ? 'Change the map' : 'Change map ' + (sel + 1)}</strong>${single() ? '' : btn('rm:' + sel, 'Remove')}${btn('done', 'Done', 'mv-b is-main')}</div>${single() ? '' : `<div class="mv-nums">${maps.map((m, i) => btn('open:' + i, i + 1, 'mv-num', `${on(sel === i)} aria-label="Change map ${i + 1}, ${esc(label(i))}"`)).join('')}${maps.length < MAX_MAPS ? btn('add', '+', 'mv-num', 'aria-label="Add a map to compare"') : ''}</div>`}</div>${pickHtml(sel)}` : '';
            if (wasOpen) sheetEl.scrollTop = shTop;
            if (openGroup >= 0) {   // bring the group that was just opened into view
                const box = ph ? sheetEl : root.querySelector('.mv-sc'), g = box && box.querySelector('.mv-gr[aria-expanded="true"]');
                if (g) {
                    const R = box.getBoundingClientRect(), its = [...box.querySelectorAll('.mv-menu .mv-li')], headH = ph ? sheetEl.firstElementChild.offsetHeight : 0;
                    const low = its[its.length - 1].getBoundingClientRect().bottom - R.bottom + 6, up = g.getBoundingClientRect().top - R.top - headH;
                    if (low > 0) box.scrollTop += Math.max(0, Math.min(low, up));
                }
            }
            closeBtn.hidden = !(full() && ph);
            if (keep) { const e = [...root.querySelectorAll('[data-do], [data-pick]')].find(x => (x.dataset.do || x.dataset.pick) === keep && x.offsetParent); if (e) e.focus({ preventScroll: true }); }
            renderDays(); renderTime(); renderInfo();
        }
        const addTile = document.createElement('button');
        addTile.type = 'button'; addTile.className = 'mv-add'; addTile.dataset.do = 'add'; addTile.textContent = '+ Add a map to compare';

        // ================================================================ layout: the largest size that shows every map whole
        const nav = document.querySelector('body > nav, body > header + nav, nav');
        const navH = () => (nav && getComputedStyle(nav).position === 'sticky' ? nav.offsetHeight : 0);   // the site menu stays over the top of the page
        const viewH = () => (full() ? window.innerHeight - 24
            : Math.max(420, Math.min(window.innerHeight - navH() - 16, Math.max(760, window.innerHeight - (root.getBoundingClientRect().top + window.scrollY) - 12))));
        function fit(pw) {
            const vis = visible(), n = vis.length, W = root.clientWidth - (pw ? pw + GRIP : 0), H = viewH() - (pw ? 0 : 64);
            let best = null;
            for (let c = 1; c <= n; c++) {
                const r = Math.ceil(n / c), cw = (W - GAP * (c - 1)) / c - 2, ch = Math.max(100, (H - GAP * (r - 1)) / r - STRIP - 2);
                const w = vis.map(p => Math.floor(Math.max(120, Math.min(cw, ch * p.asp, (p.view && (p.view.maxWidth || (p.view.hours && p.view.hours.length < 2 && !p.view.frame && cfg.singleMaxWidth))) || 1e4))));
                const area = Math.min(...w.map((x, i) => x * x / vis[i].asp));
                if (!best || area > best.area * 1.01) {
                    const h = w.map((x, i) => x / vis[i].asp + STRIP + 2);
                    best = { area, c, w, cw: Math.max(...w) + 2, h: Array.from({ length: r }, (_, k) => Math.max(...h.slice(k * c, k * c + c))).reduce((a, b) => a + b + GAP) };
                }
            }
            return best;
        }
        const maxPanel = () => Math.max(MIN_PANEL, Math.min(MAX_PANEL, root.clientWidth - GRIP - 280));
        const clampPanel = w => Math.round(clamp(w, MIN_PANEL, maxPanel()));
        function autoPanel() { const f = fit(290); return clamp(root.clientWidth - GRIP - f.c * (f.cw + GAP), 290, 360); }
        function layout() {
            if (phone()) {
                work.style.height = ''; grid.style.gridTemplateColumns = '';
                panes.forEach(p => {
                    if (p.el.hidden) return;
                    const w = p.stage.parentNode.clientWidth;
                    let h = w / p.asp;
                    if (p.view && p.view.frame) h = Math.max(w / p.view.frame.crop.w, 0.6) * p.view.frame.crop.h;
                    if (full()) h = Math.max(200, window.innerHeight - foot.offsetHeight - top.offsetHeight - STRIP - 70);
                    p.size(0, Math.round(h));
                });
                return;
            }
            const pw = clampPanel(panelW || autoPanel()), withSide = fit(pw), without = fit(0);
            canHide = without.area > withSide.area * 1.02;
            const s = side || !canHide, f = s ? withSide : without;
            work.style.height = Math.round(s ? Math.min(viewH(), Math.max(560, f.h)) : f.h) + 'px';   // no taller than the maps need, with room for the controls
            sideEl.hidden = grip.hidden = !s;
            sideEl.style.width = pw + 'px';
            grip.setAttribute('aria-valuenow', pw); grip.setAttribute('aria-valuemin', MIN_PANEL); grip.setAttribute('aria-valuemax', maxPanel());
            grid.style.gridTemplateColumns = `repeat(${f.c}, ${f.cw}px)`;
            visible().forEach((p, i) => p.size(f.w[i], Math.round(f.w[i] / p.asp)));
        }

        // ---- the edge of the panel ----
        const setPanel = w => { panelW = w ? clampPanel(w) : 0; store.set('cmw-viewer-panel-width', panelW || ''); };
        grip.addEventListener('pointerdown', e => {
            if (e.button) return;
            const x0 = e.clientX, w0 = sideEl.offsetWidth;
            let moved = false;
            root.classList.add('is-pulling');
            const mv = v => { if (Math.abs(v.clientX - x0) > 2) moved = true; if (moved) { panelW = clampPanel(w0 + v.clientX - x0); layout(); } };
            const up = () => {
                removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
                root.classList.remove('is-pulling');
                if (moved) { setPanel(panelW); render(); }
            };
            addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
        });
        grip.addEventListener('dblclick', () => { setPanel(0); render(); });
        grip.addEventListener('keydown', e => {
            if (!/^Arrow(Left|Right)$/.test(e.key)) return;
            e.preventDefault(); e.stopPropagation();
            setPanel(sideEl.offsetWidth + (e.key === 'ArrowLeft' ? -24 : 24)); render();
        });

        // ================================================================ actions
        const remember = () => { undo.push(JSON.stringify(maps)); if (undo.length > 40) undo.shift(); };
        function writeHash() {
            const q = new URLSearchParams();
            maps.forEach((st, i) => cfg.selectors.forEach(s => q.set((i ? i + 1 + '.' : '') + s.key, st[s.key])));
            if (one && !single()) q.set('view', 'one');
            store.set(MEM, q.toString());
            try { history.replaceState(null, '', '#' + q.toString()); } catch (e) { /* file:// etc. */ }
        }
        // after the maps change: load only the ones that did
        async function refresh() {
            const n = ++loads;
            const jobs = panes.map((p, i) => p.load(maps[i]));
            render();
            await Promise.all(jobs.map(async j => { await j; if (n !== loads) return; buildClock(1); renderDays(); await show(1); }));   // each map appears as soon as it is found
        }
        function changed(st) {
            stop();
            maps[sel] = fix(st);
            writeHash();
            refresh();
        }
        // a new map starts as the selected one with the next choice that is not on screen yet
        function nextState() {
            const base = maps[sel], taken = new Set(maps.map(m => JSON.stringify(m)));
            for (const x of extras(base).filter(y => y.s.top)) for (const o of x.opts) { const st = fix(Object.assign({}, base, { [x.s.key]: o.value })); if (!taken.has(JSON.stringify(st))) return st; }
            for (const g of groupsOf(base)) for (const o of g.opts) { if (o.href) continue; const st = fix(Object.assign({}, base, o.head ? { [listSel.within]: o.head } : {}, { [listSel.key]: o.value }, o.set)); if (!taken.has(JSON.stringify(st))) return st; }
            return Object.assign({}, base);
        }
        function toMap() {   // on a phone, put the map being changed above the panel
            if (!phone() || !sheet) return;
            const y = panes[sel].el.getBoundingClientRect().top;
            window.scrollBy(0, y - 60);   // clear of the site's menu button
        }
        const A = {
            open(i) { sel = +i; menu = false; openGroup = -1; if (phone()) { if (full()) setFull(false); sheet = true; want = 'open:' + i; render(); toMap(); } else { side = true; store.set('cmw-viewer-menu-hidden', ''); render(); } },
            num(i) { sel = +i; menu = false; render(); show(1); },
            done() { sheet = false; want = 'open:' + sel; render(); },
            menu() { menu = !menu; openGroup = -1; render(); },
            group(n) { openGroup = openGroup === +n ? -1 : +n; menu = true; render(); },
            pick(j) { const [head, value, set] = JSON.parse(j); remember(); menu = false; openGroup = -1; want = 'menu'; changed(Object.assign({}, maps[sel], head ? { [listSel.within]: head } : {}, { [listSel.key]: value }, set)); },
            set(s) { const k = s.indexOf('='); if (maps[sel][s.slice(0, k)] === s.slice(k + 1)) return; remember(); changed(Object.assign({}, maps[sel], { [s.slice(0, k)]: s.slice(k + 1) })); },
            add() {
                if (maps.length >= MAX_MAPS) return;
                stop(); remember();
                maps.push(nextState());
                const p = makePane();
                panes.push(p); grid.appendChild(p.el);
                sel = maps.length - 1; menu = false; openGroup = -1;
                if (phone()) sheet = true; else side = true;
                writeHash(); refresh(); toMap();
                const r = work.getBoundingClientRect();
                if (!phone() && !full() && r.bottom > window.innerHeight + 4) window.scrollBy({ top: r.top - navH() - 8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
            },
            rm(i) {
                if (single()) return;
                stop(); remember();
                maps.splice(+i, 1); panes.splice(+i, 1)[0].el.remove();
                sheet = false; menu = false; if (sel >= maps.length) sel = maps.length - 1;
                want = 'num:' + sel;
                writeHash(); refresh();
            },
            undo() {
                const u = undo.pop();
                if (!u) return;
                stop();
                maps = JSON.parse(u);
                while (panes.length > maps.length) panes.pop().el.remove();
                while (panes.length < maps.length) { const p = makePane(); panes.push(p); grid.appendChild(p.el); }
                if (sel >= maps.length) sel = maps.length - 1;
                sheet = false; menu = false;
                writeHash(); refresh();
            },
            view(v) { one = v === 'one'; sheet = false; writeHash(); render(); show(1); },
            side() { side = !side; store.set('cmw-viewer-menu-hidden', side ? '' : '1'); render(); },
            zoom(d) { panes[sel].zoom(d === 'in' ? 1.6 : d === 'out' ? 1 / 1.6 : 1e-3); },
            full() { setFull(!full()); },
        };
        // Full screen: the whole viewer over the page, CSS only so it works on an iPhone too (.cmw-expanded in style.css)
        function setFull(v) {
            sheet = false;
            root.classList.toggle('cmw-expanded', v);
            document.body.classList.toggle('cmw-expand-open', v);
            panes.forEach(p => { p.z = { s: 1, x: 0.5, y: 0.5 }; });
            want = v && phone() ? '' : v ? 'full' : phone() ? 'open:' + sel : 'full';
            render(); layout();
            if (v && phone()) {
                closeBtn.focus({ preventScroll: true });
                // phone held upright: a wide map is no bigger than before, so fill the height and drag it sideways, starting a little left of the middle
                const p = panes[sel], b = p.box();
                if (window.innerHeight > window.innerWidth && b.H > b.h * 1.15) { p.z = { s: clamp(b.H / b.h, 1, 6), x: 0.42, y: 0.5 }; p.place(); }
            }
        }
        closeBtn.addEventListener('click', () => setFull(false));
        root.addEventListener('click', e => {
            const b = e.target.closest('[data-do]');
            if (!b || !root.contains(b)) return;
            const s = b.dataset.do, i = s.indexOf(':');
            A[i < 0 ? s : s.slice(0, i)](i < 0 ? '' : s.slice(i + 1));
        });
        root.addEventListener('change', e => { const k = e.target.dataset.pick; if (k) { remember(); changed(Object.assign({}, maps[sel], { [k]: e.target.value })); } });

        P('.mv-prev').addEventListener('click', () => step(-1));
        P('.mv-next').addEventListener('click', () => step(1));
        playBtn.addEventListener('click', play);
        speedBtn.addEventListener('click', () => { speedI = (speedI + 1) % speeds.length; speedBtn.textContent = ['1×', '2×', '4×'][speedI]; });
        slider.addEventListener('input', () => { stop(); picked = true; t = tl[+slider.value]; show(1); });

        // keyboard, when focus is inside the viewer: arrows step, 1 to 4 pick a map, + - 0 zoom, Escape closes
        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if (menu) { menu = false; want = 'menu'; render(); } else if (sheet) A.done(); else if (full()) setFull(false);
        });
        root.addEventListener('keydown', e => {
            if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'SELECT') return;
            if (/^[1-4]$/.test(e.key) && maps[e.key - 1]) A.num(e.key - 1);
            else if (e.key === '+' || e.key === '=') A.zoom('in');
            else if (e.key === '-') A.zoom('out');
            else if (e.key === '0') A.zoom('fit');
            else if (e.key === 'ArrowLeft' && e.target !== slider) { e.preventDefault(); step(-1); }
            else if (e.key === 'ArrowRight' && e.target !== slider) { e.preventDefault(); step(1); }
        });

        // ================================================================ the text under the maps
        function renderInfo() {
            const v = panes[sel].view;
            if (!v) return;
            const i = v.info || {};
            $('.mv-title').textContent = v.title;
            $('.mv-info-body').innerHTML =
                (i.what ? `<h3>What is this?</h3><p>${i.what}</p>` : '') +
                (i.how ? `<h3>How to use it</h3><p>${i.how}</p>` : '') +
                (v.frame ? '' : '<p>Zoom with a pinch, a double-click or Ctrl + scroll, then drag to move around. Maps of the same area move together.</p>') +
                (i.source ? `<p class="mv-source">Source: ${i.sourceUrl ? `<a href="${esc(i.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(i.source)}</a>` : esc(i.source)}${i.credit || ''}</p>` : '');
        }
        function renderGuide() {
            const p = pacificNow();
            const clock = h => { const x = ((h % 24) + 24) % 24; return `${x % 12 === 0 ? 12 : x % 12} ${x < 12 ? 'AM' : 'PM'}`; };
            $('.mv-timeguide-body').innerHTML = `<p>Forecast models run on <strong>UTC</strong> (&ldquo;Zulu&rdquo;, Z). Pacific time is currently <strong>${p.abbr}</strong>, UTC&minus;${p.offset}, so subtract ${p.offset} hours from a Z time.</p>
                <ul>
                    <li><strong>12Z</strong> = ${clock(12 - p.offset)} ${p.abbr}, same day</li>
                    <li><strong>18Z</strong> = ${clock(18 - p.offset)} ${p.abbr}, same day</li>
                    <li><strong>00Z</strong> = ${clock(-p.offset)} ${p.abbr}, <em>previous</em> calendar day</li>
                    <li><strong>06Z</strong> = ${clock(6 - p.offset)} ${p.abbr}, <em>previous</em> calendar day</li>
                </ul>
                <p>This page shows Pacific time first with the Z time beside it, and the day labels under the slider mark where each Pacific day begins. Each map finds its own newest model run, so two maps can come from runs hours apart.</p>`;
        }

        let lastW = 0, lastH = 0;
        const resized = () => {
            const w = root.clientWidth, h = window.innerHeight, ph = phone();
            if (w === lastW && (h === lastH || (ph && !full()))) return;   // a phone's address bar coming and going is not a new layout
            lastW = w; lastH = h;
            render();
        };
        window.addEventListener('resize', resized);
        if (window.ResizeObserver) new ResizeObserver(resized).observe(root);
        // a link opened on this page (or edited in the address bar) while it is already open
        window.addEventListener('hashchange', () => { if (location.hash.includes('=')) location.reload(); });   // not for a plain #section link

        renderGuide();
        refresh();
    }

    window.CMWViewer = { mount };
}());
