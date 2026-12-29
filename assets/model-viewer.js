// Shared model-image viewer for the synoptic and precipitation tool pages.
//
//   CMWViewer.mount(rootEl, { selectors: [...], resolve(state) { ... } })
//
// `selectors` are chip groups ({key, label, options: [{value,label}] or a
// function of the state}). `resolve(state)` returns the current product:
//   { title, hours: [0, 6, ...] | [null], urlFor(run, hour), runs: [Date, ...],
//     runExact: bool, info: { what, how, source, sourceUrl }, fallbackUrl }
// `runs` are candidate model runs, newest first; the viewer loads the first
// frame of each until one works, so a missing newest run falls back to the
// previous one. Single-image products use hours: [null].
//
// Side by side: a view may also carry `compare: [{label, view}, {label, view}]` (two ordinary views, each with its
// own runs, hours and urlFor). The viewer then finds the newest run of each, keeps the forecast times both have a
// frame for, and steps through them together, with the two maps next to each other (stacked on a narrow screen). Two
// single-image products (hours: [null]) are simply shown together, each at its own newest run.
//
// Observations by the clock (the satellite loop): `observed: 'text'` plus `clock: true` shows each frame's Pacific time
// with minutes and its Z time; `startAtEnd` opens on the newest frame; `frameScale` shortens the play delay (0.35 for
// 10-minute frames); `overlay` is an SVG element (viewBox matching the image, preserveAspectRatio none) laid over the
// image that follows it through zoom and pan.
//
// Part of a figure: `crop: { w, h, fits(img), parts: [[sx, sy, sw, sh, dx, dy, dw, dh], ...] }` draws those pieces of the source
// image on a w x h canvas laid over a blank image of that size, so zoom, pan and Expand work as usual. It works in side by
// side too. If `fits` says the source has changed its layout, the whole figure is shown instead of a wrong crop.
//
// Controls: a sidebar on the left. The selector marked `list: true` (the product) is a list with one group open at a time; give
// it `within: '<key>'` to group it by another selector (the type), which then has no control of its own. `top: true` (the
// model, which map of a set) goes in a row right above the map, as buttons, or a dropdown when the labels are long (an option can
// carry a `short` label for its button). Every other selector is a dropdown in the sidebar. "Hide" folds the sidebar away. Below 900 px one button under the
// page title opens the same controls in a panel at the bottom of the screen, with the map still showing above it.
//
// Look: a video player. The controls are a slim strip under the image, a tap on the image expands it (dark background), and
// on a phone held upright the expanded map fills the height left on screen and is dragged sideways instead of shrunk to
// the screen width. The valid time and model run are in the strip; only a `clock` loop stamps its time on the image.
//
// Cropped page: a view may carry `frame: {url, width, height, crop: {x, y, w, h}}` instead of images. Another site's page is
// loaded at that fixed size (so its layout never changes), then clipped to the crop box and scaled to fit the column.
(function () {
    'use strict';

    const PAC = 'America/Los_Angeles';
    const fmtPac = new Intl.DateTimeFormat('en-US', {
        timeZone: PAC, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', timeZoneName: 'short',
    });
    const fmtDay = new Intl.DateTimeFormat('en-US', { timeZone: PAC, weekday: 'short', month: 'numeric', day: 'numeric' });
    const fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: PAC });
    const fmtOnlyHour = new Intl.DateTimeFormat('en-US', { timeZone: PAC, hour: 'numeric', hour12: false });
    const fmtPacMin = new Intl.DateTimeFormat('en-US', {
        timeZone: PAC, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    const fmtObsDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    const pad = (n, w) => String(n).padStart(w || 2, '0');
    const zulu = d => `${pad(d.getUTCHours())}Z ${DOW[d.getUTCDay()]} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    const pacific = d => fmtPac.format(d).replace(',', '').replace(/,/g, '');
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    // "PDT (UTC-7)" or "PST (UTC-8)" for right now, so the explainer is never stale.
    function pacificNow() {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: PAC, timeZoneName: 'short' }).formatToParts(new Date());
        const abbr = (parts.find(p => p.type === 'timeZoneName') || {}).value || 'PT';
        return { abbr, offset: abbr === 'PDT' ? 7 : 8 };
    }

    function probe(url) {
        return new Promise(resolve => {
            const im = new Image();
            im.onload = () => resolve(true);
            im.onerror = () => resolve(false);
            im.src = url;
        });
    }

    // Show a loaded frame: the image itself, or only the pieces a `crop` asks for (drawn on `canvas`, over a blank image of that size)
    function paint(im, canvas, crop, loaded) {
        canvas.hidden = !crop || !crop.fits(loaded);
        if (canvas.hidden) { im.src = loaded.src; return; }
        canvas.width = crop.w;
        canvas.height = crop.h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, crop.w, crop.h);
        ctx.imageSmoothingQuality = 'high';
        crop.parts.forEach(p => ctx.drawImage(loaded, ...p));
        im.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${crop.w}" height="${crop.h}"/>`);
    }

    // A run counts as usable when at least this share of its frames exist; a run still being posted falls short.
    const MIN_SHARE = 0.75;
    const PREV_MSG = 'The newest run is still incomplete. Loading the previous run…';

    // Which forecast hours of run `r` have a frame (a few requests at a time; the browser keeps what it loads).
    async function probeHours(v, r, hours, stale) {
        const have = new Set();
        let next = 0;
        const worker = async () => {
            while (next < hours.length && !stale()) {
                const h = hours[next++];
                if (await probe(v.urlFor(r, h))) have.add(h);
            }
        };
        await Promise.all(Array.from({ length: Math.min(6, hours.length) }, worker));
        return have;
    }

    // Newest run that looks complete; if none does, the fullest run that has any frame.
    // A run with many frames is judged from a sample (first, middle and last forecast hour) instead of every frame:
    // the sources post a run in order, so the last frame existing means the run is whole, and the frames are large
    // (a Utah map is over 1 MB), so asking for all of them just to pick a run made the page slow or time out.
    // Any individual frame that is still missing is skipped when playing (see show()).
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
        const state = {};
        // restore from the URL hash so a view can be shared
        const hash = new URLSearchParams(location.hash.slice(1));
        cfg.selectors.forEach(s => {
            const opts = typeof s.options === 'function' ? s.options(state) : s.options;
            const want = hash.get(s.key);
            state[s.key] = (opts.find(o => o.value === want && !o.href) || opts[0]).value;
        });

        root.classList.add('mv');
        root.innerHTML = `
            <div class="mv-side">
                <button type="button" class="mv-now" aria-expanded="false" aria-controls="mv-panel"><span class="mv-now-title"></span><span class="mv-now-show">Show menu</span></button>
                <div class="mv-backdrop" hidden></div>
                <div class="mv-panel" id="mv-panel" role="group" aria-label="Choose a map">
                    <div class="mv-panel-head"><strong>Choose a map</strong><button type="button" class="mv-hide">Hide</button><button type="button" class="mv-done">Done</button></div>
                    <div class="mv-selectors"></div>
                </div>
            </div>
            <div class="mv-main">
            <h2 class="mv-title" aria-live="polite"></h2>
            <div class="mv-top"></div>
            <p class="mv-panhint">Drag to pan, or turn your phone for the whole map.</p>
            <div class="mv-screen">
            <div class="mv-stage">
                <img class="mv-img" alt="" draggable="false" />
                <div class="mv-overlay" hidden aria-hidden="true"></div>
                <div class="mv-zoom" role="group" aria-label="Zoom">
                    <button type="button" class="mv-zbtn mv-zin" aria-label="Zoom in">+</button>
                    <button type="button" class="mv-zbtn mv-zout" aria-label="Zoom out">&minus;</button>
                    <button type="button" class="mv-zbtn mv-zreset" aria-label="Fit to width">Fit</button>
                    <button type="button" class="mv-zbtn mv-zfull" aria-pressed="false" aria-label="Expand the map to fill the screen">&#10530; Expand</button>
                </div>
                <div class="mv-loading" hidden>Loading…</div>
                <div class="mv-fail" hidden></div>
            </div>
            </div>
            <div class="mv-pairwrap mv-off">
                <div class="mv-pair-tools" role="group" aria-label="Zoom both maps">
                    <span>Zoom both:</span>
                    <button type="button" class="mv-zbtn mv-pzin" aria-label="Zoom both in">+</button>
                    <button type="button" class="mv-zbtn mv-pzout" aria-label="Zoom both out">&minus;</button>
                    <button type="button" class="mv-zbtn mv-pzreset" aria-label="Fit both to width">Fit</button>
                    <span class="mv-pair-tip">When zoomed, scroll or drag either map and the other follows.</span>
                </div>
                <div class="mv-pair">
                    <figure class="mv-pair-fig"><figcaption></figcaption><div class="mv-pair-view"><img class="mv-pair-img" alt="" draggable="false" /></div></figure>
                    <figure class="mv-pair-fig"><figcaption></figcaption><div class="mv-pair-view"><img class="mv-pair-img" alt="" draggable="false" /></div></figure>
                </div>
            </div>
            <div class="mv-frame mv-off"></div>
            <div class="mv-bar">
                <div class="mv-controls" hidden>
                    <button type="button" class="mv-btn mv-prev" aria-label="Previous frame">&#9664;</button>
                    <button type="button" class="mv-btn mv-play" aria-label="Play">&#9654;</button>
                    <button type="button" class="mv-btn mv-next" aria-label="Next frame">&#9654;</button>
                    <div class="mv-sliderwrap">
                        <input type="range" class="mv-slider" min="0" value="0" step="1" aria-label="Forecast hour" />
                        <div class="mv-days" aria-hidden="true"></div>
                    </div>
                    <button type="button" class="mv-btn mv-speed" aria-label="Playback speed">1×</button>
                </div>
                <div class="mv-time" aria-live="polite"></div>
            </div>
            <figure class="mv-extra" hidden><img class="mv-extra-img lightbox-img" alt="" /><figcaption></figcaption></figure>
            <details class="mv-info" open>
                <summary>What this shows</summary>
                <div class="mv-info-body"></div>
            </details>
            <details class="mv-timeguide">
                <summary>Reading the times (Z = UTC)</summary>
                <div class="mv-timeguide-body"></div>
            </details>
            </div>`;

        const $ = sel => root.querySelector(sel);
        const selBox = $('.mv-selectors'), topBox = $('.mv-top'), titleEl = $('.mv-title'), img = $('.mv-img');
        const pairEl = $('.mv-pairwrap'), pairViews = [...root.querySelectorAll('.mv-pair-view')], pairImgs = [...root.querySelectorAll('.mv-pair-img')], pairCaps = [...root.querySelectorAll('.mv-pair-fig figcaption')];
        const loadingEl = $('.mv-loading'), failEl = $('.mv-fail');
        const controls = $('.mv-controls'), slider = $('.mv-slider'), daysEl = $('.mv-days');
        const bar = $('.mv-bar'), playBtn = $('.mv-play'), speedBtn = $('.mv-speed'), timeEl = $('.mv-time');
        const infoBody = $('.mv-info-body'), guideBody = $('.mv-timeguide-body');

        let view = null, run = null, idx = 0, timer = null, token = 0, lastTitle = null;
        const overlayEl = $('.mv-overlay');
        const cropCanvas = document.createElement('canvas');   // sits in the overlay, which follows the image through zoom and pan
        const pairCanvases = pairViews.map(v => {
            const c = document.createElement('canvas');
            c.className = 'mv-pair-crop';
            c.hidden = true;
            c.setAttribute('aria-hidden', 'true');
            return v.appendChild(c);
        });
        const missing = new Set();
        const speeds = [1000, 500, 250];
        let speedI = 0;

        const optionsOf = (s, st) => (typeof s.options === 'function' ? s.options(st) : s.options);
        const parentKeys = new Set(cfg.selectors.map(s => s.within).filter(Boolean));   // selectors shown as the headings of a list

        function renderSelectors() {
            const had = selBox.contains(document.activeElement) || topBox.contains(document.activeElement) ? document.activeElement.dataset.pick : null;   // keep the keyboard's place
            selBox.innerHTML = '';
            topBox.innerHTML = '';
            cfg.selectors.forEach(s => {
                let opts = optionsOf(s, state);
                if (!opts.find(o => o.value === state[s.key])) state[s.key] = opts[0].value;
                if (parentKeys.has(s.key)) return;
                const parent = s.within && cfg.selectors.find(x => x.key === s.within);
                const heads = parent ? optionsOf(parent, state) : [];
                if (heads.length > 1) opts = heads.flatMap(h => optionsOf(s, Object.assign({}, state, { [s.within]: h.value })).map(o => Object.assign({}, o, { group: h.label, head: h.value })));
                if (opts.length < 2 && !s.alwaysShow) return;
                const asSelect = s.top ? opts.map(o => o.short || o.label).join('').length > 62 : !s.list;
                const g = document.createElement('div');
                g.className = 'mv-group';
                g.innerHTML = `<span class="mv-label" id="mvl-${s.key}">${esc(typeof s.label === 'function' ? s.label(state) : s.label)}</span>`;
                const chips = document.createElement('div');
                chips.className = asSelect ? 'mv-select-wrap' : s.list ? 'mv-chips mv-list' : 'mv-chips';
                chips.setAttribute('role', asSelect ? 'group' : 'radiogroup');
                chips.setAttribute('aria-labelledby', 'mvl-' + s.key);
                if (asSelect) {
                    const sel = document.createElement('select');
                    sel.className = 'mv-select';
                    sel.dataset.pick = s.key;
                    sel.setAttribute('aria-labelledby', 'mvl-' + s.key);
                    sel.innerHTML = opts.map(o => `<option value="${esc(o.value)}"${o.value === state[s.key] ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
                    sel.addEventListener('change', () => { state[s.key] = sel.value; changed(); });
                    chips.appendChild(sel);
                } else {
                    let lastGroup = null, dropBox = null;
                    opts.forEach(o => {
                        if (o.group && o.group !== lastGroup) {
                            lastGroup = o.group; dropBox = null;
                            if (o.drop || s.list) {
                                // a group marked `drop` is a collapsible dropdown: a summary line with the group name (and an optional note), the chips inside.
                                // In a list every group is one of these. The group with the current choice is open, and opening another closes it.
                                const d = document.createElement('details');
                                d.className = 'mv-drop';
                                d.open = opts.some(x => x.group === o.group && x.value === state[s.key]);
                                const sm = document.createElement('summary');
                                sm.innerHTML = `${esc(o.group)}${o.groupNote ? ` <small>${esc(o.groupNote)}</small>` : ''}`;
                                d.appendChild(sm);
                                dropBox = document.createElement('div');
                                dropBox.className = 'mv-drop-chips';
                                d.appendChild(dropBox);
                                d.addEventListener('toggle', () => { if (d.open) chips.querySelectorAll('.mv-drop[open]').forEach(x => { if (x !== d) x.open = false; }); });
                                chips.appendChild(d);
                            } else {          // an option can carry a group name: shown as a small heading above its chips
                                const h = document.createElement('span');
                                h.className = 'mv-sub';
                                h.textContent = o.group;
                                chips.appendChild(h);
                            }
                        }
                        // an option with an href is a link out to another site (opens in a new tab), not a product
                        if (o.href) {
                            const a = document.createElement('a');
                            a.className = 'mv-chip mv-chip-link';
                            a.textContent = o.label;
                            a.href = o.href;
                            a.target = '_blank';
                            a.rel = 'noopener noreferrer';
                            (dropBox || chips).appendChild(a);
                            return;
                        }
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'mv-chip';
                        b.textContent = o.short || o.label;
                        if (o.short) { b.title = o.label; b.setAttribute('aria-label', o.label); }
                        b.setAttribute('role', 'radio');
                        b.setAttribute('aria-checked', o.value === state[s.key] ? 'true' : 'false');
                        b.dataset.pick = s.key + '=' + o.value;
                        b.addEventListener('click', () => { if (o.head) state[s.within] = o.head; state[s.key] = o.value; changed(); });
                        (dropBox || chips).appendChild(b);
                    });
                }
                g.appendChild(chips);
                (s.top ? topBox : selBox).appendChild(g);
            });
            root.classList.toggle('mv-has-top', !!topBox.children.length);
            topBox.querySelectorAll('[aria-checked="true"]').forEach(x => { const r = x.parentElement; r.scrollLeft = x.offsetLeft - r.offsetLeft - (r.clientWidth - x.offsetWidth) / 2; });   // on a phone the row may run off the side
            const again = had && [...root.querySelectorAll('[data-pick]')].find(x => x.dataset.pick === had);
            if (again) again.focus({ preventScroll: true });
        }

        // The sidebar: "Hide" folds it away (remembered on this device). On a small screen it is a panel that opens from the bottom.
        const wide = window.matchMedia('(min-width: 900px)');
        const nowBtn = $('.mv-now'), panel = $('.mv-panel'), mainEl = $('.mv-main'), backdrop = $('.mv-backdrop');
        const HIDE_KEY = 'cmw-viewer-menu-hidden';
        function setHidden(on) {
            root.classList.toggle('mv-side-off', on);
            nowBtn.setAttribute('aria-expanded', on ? 'false' : 'true');
            try { if (on) localStorage.setItem(HIDE_KEY, '1'); else localStorage.removeItem(HIDE_KEY); } catch (e) { /* private window */ }
        }
        function setSheet(on) {
            root.classList.toggle('mv-sheet-open', on);
            document.body.classList.toggle('mv-sheet-body', on);
            nowBtn.setAttribute('aria-expanded', on ? 'true' : 'false');
            panel.setAttribute('role', on ? 'dialog' : 'group');
            backdrop.hidden = !on;
            mainEl.inert = on;
            if (on) $('.mv-done').focus({ preventScroll: true });
        }
        const closeSheet = () => { if (root.classList.contains('mv-sheet-open')) { setSheet(false); nowBtn.focus({ preventScroll: true }); } };
        nowBtn.addEventListener('click', () => {
            if (!wide.matches) return setSheet(true);
            setHidden(false);
            $('.mv-hide').focus({ preventScroll: true });
        });
        $('.mv-hide').addEventListener('click', () => { setHidden(true); nowBtn.focus({ preventScroll: true }); });
        $('.mv-done').addEventListener('click', closeSheet);
        backdrop.addEventListener('click', closeSheet);
        document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
        wide.addEventListener('change', () => setSheet(false));
        try { if (localStorage.getItem(HIDE_KEY)) root.classList.add('mv-side-off'); } catch (e) { /* private window */ }

        let playing = false;
        function stop() {
            playing = false;
            if (timer) { clearTimeout(timer); timer = null; }
            playBtn.innerHTML = '&#9654;';
            playBtn.setAttribute('aria-label', 'Play');
            playBtn.classList.remove('is-playing');
        }

        function validTime(i) {
            const h = view.hours[i];
            return h == null || !run ? null : new Date(run.getTime() + h * 3600e3);
        }

        function renderTimes() {
            const h = view.hours[idx];
            const lines = [];
            if (view.observed && view.clock && run && h != null && !view.pair) {
                const v = validTime(idx);
                lines.push(`<div class="mv-valid"><strong>${esc(fmtPacMin.format(v).replace(/,/g, ''))}</strong><span class="mv-z">${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}Z</span></div>`);
            } else if (view.observed && run && h != null && !view.pair) {
                const v = validTime(idx);
                lines.push(`<div class="mv-valid"><strong>${esc(fmtObsDay.format(v))}</strong></div>`);
                lines.push(`<div class="mv-run">${esc(view.observed)}</div>`);
            } else if (view.pair) {
                const v = view.pair.single ? null : validTime(idx), P = view.pair;
                if (P.single) lines.push('<div class="mv-run">Side by side, each at its newest run (see the headings). Dates on the figures may be Z (UTC); see &ldquo;Reading the times&rdquo; below.</div>');
                else {
                lines.push(`<div class="mv-valid"><strong>${esc(pacific(v))}</strong><span class="mv-z">${esc(zulu(v))}</span></div>`);
                lines.push(`<div class="mv-run">Side by side: ${P.common.length} forecast times have a map from both runs. Hours shown are each run&rsquo;s own forecast hour.</div>`);
                }
                P.sides.forEach((s, k) => {
                    pairCaps[k].innerHTML = `<strong>${esc(s.label)}</strong> &middot; run ${esc(zulu(s.run))}${P.single ? '' : ` &middot; F${pad(s.byValid.get(P.common[idx]), 3)}`}`;
                });
            } else if (run && h != null) {
                const v = validTime(idx);
                lines.push(`<div class="mv-valid"><strong>${esc(pacific(v))}</strong><span class="mv-z">${esc(zulu(v))}</span></div>`);
                lines.push(`<div class="mv-run">Forecast hour F${pad(h, 3)} &middot; ${esc((view.runLabel || 'model run').toLowerCase())} ${esc(zulu(run))} (${esc(pacific(run))})${view.runExact ? '' : ' &mdash; estimated, the image file does not say which run it is'}</div>`);
            } else if (h != null) {
                lines.push(`<div class="mv-run">Forecast hour F${pad(h, 3)}</div>`);
            } else if (run) {
                lines.push(`<div class="mv-run">${esc(view.runLabel || 'Model run')} ${esc(zulu(run))} (${esc(pacific(run))}). Dates on the figure may be Z (UTC); see &ldquo;Reading the times&rdquo; below.</div>`);
            } else {
                const note = view.latestNote || 'Always the most recent run available. The image itself carries the run and valid times.';
                lines.push(`<div class="mv-run">${esc(note)}</div>`);
            }
            if (view.usedPrevRun) lines.push('<div class="mv-run">The newest run is still being posted, so this is the previous run.</div>');
            if (view.pair && view.pair.sides.some(s => s.fellBack)) lines.push('<div class="mv-run">A newer run is still being posted for one of these models, so it shows its previous run.</div>');
            if (view.pairFailed) lines.push('<div class="mv-run">Side by side is not available right now (the two runs share no forecast times yet, or one is missing), so one model is shown.</div>');
            timeEl.innerHTML = lines.join('');
        }

        const fmtWd = new Intl.DateTimeFormat('en-US', { timeZone: PAC, weekday: 'short' });
        function renderDays() {
            daysEl.innerHTML = '';
            const labeled = !!run && view.hours.length > 1 && view.hours[view.hours.length - 1] - view.hours[0] >= 24;   // a loop of a few hours needs none
            daysEl.parentNode.classList.toggle('has-days', labeled);
            if (!labeled) return;
            const n = view.hours.length - 1;
            const width = daysEl.parentNode.clientWidth || 200;
            let prev = null, lastX = -1e9;
            view.hours.forEach((_, i) => {
                const v = validTime(i);
                const key = fmtDayKey.format(v);
                if (key === prev) return;
                prev = key;
                const x = i / n * width;
                if (x - lastX < 36) return; // skip a label that would crowd the previous one
                lastX = x;
                const s = document.createElement('span');
                s.style.left = (i / n * 100) + '%';
                s.textContent = fmtWd.format(v);
                s.title = fmtDay.format(v);
                daysEl.appendChild(s);
            });
        }
        window.addEventListener('resize', () => { if (view && run) renderDays(); });

        const frameBox = $('.mv-frame');
        const MIN_FRAME_SCALE = 0.6;
        function sizeFrame() {
            const f = view && view.frame, clip = frameBox.firstChild, el = clip && clip.firstChild;
            if (!f || !el) return;
            const avail = frameBox.parentNode.clientWidth;
            const k = Math.max(MIN_FRAME_SCALE, Math.min(1, avail / f.crop.w));   // on a phone the chart scrolls sideways instead of shrinking until it cannot be read
            frameBox.style.width = Math.min(avail, f.crop.w * k) + 'px';
            clip.style.width = f.crop.w * k + 'px';
            clip.style.height = f.crop.h * k + 'px';
            el.style.transform = `scale(${k}) translate(${-f.crop.x}px, ${-f.crop.y}px)`;
        }
        function renderFrame() {
            const f = view.frame;
            frameBox.classList.toggle('mv-off', !f);
            frameBox.innerHTML = '';   // removing the iframe stops the other page when you leave the product
            if (!f) return;
            const el = document.createElement('iframe');
            el.title = view.title;
            el.width = f.width;
            el.height = f.height;
            el.setAttribute('scrolling', 'no');
            el.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
            el.src = f.url;
            const clip = document.createElement('div');
            clip.className = 'mv-frame-clip';
            clip.appendChild(el);
            frameBox.appendChild(clip);
            sizeFrame();
        }
        window.addEventListener('resize', sizeFrame);

        function show(i, opts) {
            opts = opts || {};
            const dir = opts.dir || 1, n = view.hours.length;
            const t = ++token;
            idx = (i % n + n) % n;
            // step past frames already known to be missing
            for (let k = 0; k < n && missing.has(idx); k++) idx = (idx + dir + n) % n;
            slider.value = idx;
            const P = view.pair;
            const urls = P ? P.sides.map(s => s.view.urlFor(s.run, s.byValid.get(P.common[idx]))) : [view.urlFor(run, view.hours[idx])];
            const targets = P ? pairImgs : [img];
            const canvases = P ? pairCanvases : [cropCanvas], crops = P ? P.sides.map(s => s.view.crop) : [view.crop];
            failEl.hidden = true;
            if (!opts.quiet) { targets.forEach(x => x.classList.add('is-loading')); loadingEl.hidden = false; }   // no dimming between frames while playing
            let left = urls.length, bad = false;
            const ok = () => {
                if (t !== token || bad || --left) return;
                pres.forEach((pre, k) => { paint(targets[k], canvases[k], crops[k], pre); targets[k].classList.remove('is-loading'); });
                if (P) pairImgs.forEach((x, k) => { x.alt = `${P.sides[k].label}, ${view.title}`; });
                else img.alt = `${view.title}${view.hours[idx] != null ? ', forecast hour ' + view.hours[idx] : ''}`;
                loadingEl.hidden = true;
                renderTimes();
                if (opts.then) opts.then();
            };
            const err = () => {
                if (t !== token || bad) return;
                bad = true;
                // a frame the source does not have: remember it and move on to the next one
                if (n > 1 && missing.size < n - 1) {
                    missing.add(idx);
                    return show(idx + dir, Object.assign({}, opts));
                }
                stop();
                targets.forEach(x => x.classList.remove('is-loading'));
                loadingEl.hidden = true;
                fail();
            };
            const pres = urls.map(() => new Image());
            pres.forEach((pre, k) => { pre.onload = ok; pre.onerror = err; pre.src = urls[k]; });
        }

        function fail() {
            const link = view.fallbackUrl || (view.info && view.info.sourceUrl);
            failEl.innerHTML = `<p><strong>This image isn't loading right now.</strong></p>
                <p>The source site may be down, or may have moved this product.</p>
                ${link ? `<p><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open the source page &rarr;</a></p>` : ''}
                <p><button type="button" class="mv-chip mv-retry">Try again</button></p>`;
            failEl.querySelector('.mv-retry').addEventListener('click', () => load());
            failEl.hidden = false;
            img.removeAttribute('src');
            pairImgs.forEach(x => x.removeAttribute('src'));
            [cropCanvas, ...pairCanvases].forEach(c => { c.hidden = true; });
        }

        function play() {
            if (playing) return stop();
            playing = true;
            playBtn.innerHTML = '&#10074;&#10074;';
            playBtn.setAttribute('aria-label', 'Pause');
            playBtn.classList.add('is-playing');
            const tick = () => show(idx + 1, { quiet: true, then: () => { if (playing) timer = setTimeout(tick, speeds[speedI] * (view.frameScale || 1)); } });
            tick();
        }

        function renderInfo() {
            const i = view.info || {};
            infoBody.innerHTML =
                (i.what ? `<h3>What is this?</h3><p>${i.what}</p>` : '') +
                (i.how ? `<h3>How to use it</h3><p>${i.how}</p>` : '') +
                (view.frame ? '' : '<p>Tap the map to expand it. Zoom with the + and &minus; buttons, a pinch or Ctrl + scroll, then drag to move around.</p>') +
                (i.source ? `<p class="mv-source">Source: ${i.sourceUrl ? `<a href="${esc(i.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(i.source)}</a>` : esc(i.source)}</p>` : '');
        }

        function renderGuide() {
            const p = pacificNow();
            const clock = h => { const x = ((h % 24) + 24) % 24; return `${x % 12 === 0 ? 12 : x % 12} ${x < 12 ? 'AM' : 'PM'}`; };
            guideBody.innerHTML = `<p>Forecast models run on <strong>UTC</strong> (&ldquo;Zulu&rdquo;, Z). Pacific time is currently <strong>${p.abbr}</strong>, UTC&minus;${p.offset}, so subtract ${p.offset} hours from a Z time.</p>
                <ul>
                    <li><strong>12Z</strong> = ${clock(12 - p.offset)} ${p.abbr}, same day</li>
                    <li><strong>18Z</strong> = ${clock(18 - p.offset)} ${p.abbr}, same day</li>
                    <li><strong>00Z</strong> = ${clock(-p.offset)} ${p.abbr}, <em>previous</em> calendar day</li>
                    <li><strong>06Z</strong> = ${clock(6 - p.offset)} ${p.abbr}, <em>previous</em> calendar day</li>
                </ul>
                <p>This page shows Pacific time first with the Z time beside it, and the day labels under the slider mark where each Pacific day begins. Clocks change on Nov&nbsp;1, 2026 (PDT to PST), which shifts the offset by an hour.</p>`;
        }

        // Side by side: newest working run of each side, then the forecast times (run time plus hour) both have a frame for.
        async function setupPair(sides, stale) {
            const single = sides.every(s => s.view.hours.length === 1 && s.view.hours[0] == null);
            for (const s of sides) {
                const v = s.view;
                const pick = await pickRun(v, stale, () => { loadingEl.textContent = PREV_MSG; });
                if (!pick) return null;
                s.run = pick.run;
                s.fellBack = pick.fellBack;
                s.byValid = single ? new Map([[0, null]]) : new Map(v.hours.filter(h => pick.have.has(h)).map(h => [s.run.getTime() + h * 3600e3, h]));
            }
            const common = [...sides[0].byValid.keys()].filter(k => sides[1].byValid.has(k)).sort((x, y) => x - y);
            return common.length ? { sides, common, single } : null;
        }

        async function load() {
            stop();
            view = cfg.resolve(state);
            missing.clear();
            const tk = ++token;
            loadingEl.textContent = 'Loading…';
            if (view.compare) {
                loadingEl.hidden = false;
                const pair = await setupPair(view.compare, () => tk !== token);
                if (tk !== token) return;
                view = pair
                    ? Object.assign({}, view, { pair, compare: null, hours: pair.single ? [null] : pair.common.map(k => (k - pair.common[0]) / 3600e3), runs: null, runExact: true })
                    : Object.assign({}, view, { compare: null, pairFailed: true });
            }
            const showPair = !!view.pair, framed = !!view.frame;
            setPairZoom(1);
            screen.classList.toggle('mv-off', showPair || framed);
            pairEl.classList.toggle('mv-off', !showPair);
            renderFrame();
            titleEl.textContent = view.title;
            $('.mv-now-title').textContent = view.title;
            renderInfo();
            const extra = $('.mv-extra');
            if (view.extraImg) {
                $('.mv-extra-img').src = view.extraImg.url;
                $('.mv-extra-img').alt = view.extraImg.caption;
                if (window.CMWLightbox) window.CMWLightbox.bind($('.mv-extra-img'));   // click to enlarge (the viewer may build after the lightbox scanned the page)
                extra.querySelector('figcaption').textContent = view.extraImg.caption;
                extra.hidden = false;
            } else extra.hidden = true;
            const multi = view.hours.length > 1;
            controls.hidden = !multi;
            // one-panel figures can be held narrower (the page asks for it); zoom and full screen still work
            const maxW = !showPair && !framed && (view.maxWidth || (!multi && cfg.singleMaxWidth));   // a view can cap its own width (the sounding)
            [screen, bar].forEach(el => {
                el.style.maxWidth = maxW ? maxW + 'px' : '';
                el.style.marginLeft = el.style.marginRight = maxW ? 'auto' : '';
            });
            // an observed loop keeps its time on the image; forecast maps have titles and color scales there, so theirs is in the strip
            (view.clock && !showPair && !framed ? stage : bar).appendChild(timeEl);
            slider.max = view.hours.length - 1;
            if (view.startAtEnd && view.title !== lastTitle) idx = view.hours.length - 1;   // a new loop opens on its newest frame
            lastTitle = view.title;
            idx = Math.min(idx, view.hours.length - 1);
            const over = view.overlay || (view.crop && cropCanvas);
            overlayEl.replaceChildren(...(over ? [over] : []));
            overlayEl.hidden = !over || showPair || framed;
            if (!multi) idx = 0;
            img.alt = view.title;

            // choose the newest candidate run whose first frame exists
            run = showPair && !view.pair.single ? new Date(view.pair.common[0]) : null;
            if (!showPair && view.runs && view.runs.length) {
                const t = ++token;
                loadingEl.hidden = false;
                const pick = await pickRun(view, () => t !== token, () => { loadingEl.textContent = PREV_MSG; });
                if (t !== token) return;
                if (!pick) { loadingEl.hidden = true; fail(); renderTimes(); renderDays(); return; }
                run = pick.run;
                view.usedPrevRun = pick.fellBack;
                view.hours.forEach((h, i) => { if (!pick.have.has(h)) missing.add(i); });
            }
            renderDays();
            renderTimes();
            if (framed) loadingEl.hidden = true;
            else show(idx);
        }

        function changed() {
            const p = new URLSearchParams();
            cfg.selectors.forEach(s => p.set(s.key, state[s.key]));
            try { history.replaceState(null, '', '#' + p.toString()); } catch (e) { /* file:// etc. */ }
            renderSelectors();
            resetZoom();
            load();
        }

        // controls
        $('.mv-prev').addEventListener('click', () => { stop(); show(idx - 1, { dir: -1 }); });
        $('.mv-next').addEventListener('click', () => { stop(); show(idx + 1); });
        playBtn.addEventListener('click', play);
        speedBtn.addEventListener('click', () => {
            speedI = (speedI + 1) % speeds.length;
            speedBtn.textContent = ['1\u00d7', '2\u00d7', '4\u00d7'][speedI];
        });
        slider.addEventListener('input', () => { stop(); show(+slider.value); });

        // ---- zoom and pan: the image is scaled inside the stage; frames keep the zoom as you step through them ----
        const stage = $('.mv-stage'), screen = $('.mv-screen');
        const Z = { s: 1, x: 0, y: 0, baseH: 0 }, MAX_ZOOM = 6, MIN_ZOOM = 0.4;   // below 1 the figure is shrunk to a share of the frame width
        const pointers = new Map();
        let pinch = null, panFrom = null, moved = false;
        function applyZoom() {
            if (Z.s < 1) {   // smaller than the default: set the width, centered; the frame follows the figure's height
                Z.x = 0; Z.y = 0;
                img.style.transform = '';
                img.style.setProperty('width', `${Z.s * 100}%`, 'important');
                img.style.setProperty('margin', '0 auto', 'important');
                stage.classList.remove('is-zoomed');
                stage.style.touchAction = 'pan-y';
                syncOverlay();
                return;
            }
            img.style.removeProperty('width');
            img.style.removeProperty('margin');
            const sw = stage.clientWidth, sh = stage.clientHeight, iw = img.offsetWidth, ih = img.offsetHeight;
            Z.x = Math.min(0, Math.max(sw - iw * Z.s, Z.x));
            Z.y = Math.min(0, Math.max(sh - ih * Z.s, Z.y));
            if (Z.s === 1) { Z.x = 0; Z.y = 0; }
            img.style.transform = Z.s === 1 ? '' : `translate(${Z.x}px, ${Z.y}px) scale(${Z.s})`;
            stage.classList.toggle('is-zoomed', Z.s > 1);
            stage.style.touchAction = Z.s > 1 ? 'none' : 'pan-y';
            syncOverlay();
        }
        // the overlay sits exactly on the image, with the same zoom transform
        function syncOverlay() {
            if (overlayEl.hidden) return;
            overlayEl.style.left = img.offsetLeft + 'px';
            overlayEl.style.top = img.offsetTop + 'px';
            overlayEl.style.width = img.offsetWidth + 'px';
            overlayEl.style.height = img.offsetHeight + 'px';
            overlayEl.style.transform = img.style.transform;
        }
        img.addEventListener('load', syncOverlay);
        window.addEventListener('resize', syncOverlay);
        if (window.ResizeObserver) new ResizeObserver(syncOverlay).observe(img);   // the map also changes size with its shape and the sidebar
        function zoomAt(factor, cx, cy) {
            let ns = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Z.s * factor));
            if ((Z.s < 1 && ns > 1) || (Z.s > 1 && ns < 1)) ns = 1;   // the default size is always a stop on the way through
            if (ns === Z.s) return;
            if (ns < 1) { Z.s = ns; stage.style.height = ''; applyZoom(); return; }
            if (Z.s < 1) { Z.s = 1; applyZoom(); }                      // leave the shrunk state before zooming in
            if (ns === 1) { Z.s = 1; stage.style.height = ''; applyZoom(); return; }
            if (Z.s === 1) { Z.baseH = stage.offsetHeight; stage.style.height = Z.baseH + 'px'; }   // hold the stage height while zoomed
            const r = ns / Z.s;
            Z.x = cx - (cx - Z.x) * r;
            Z.y = cy - (cy - Z.y) * r;
            Z.s = ns;
            applyZoom();
        }
        function resetZoom() { Z.s = 1; Z.x = 0; Z.y = 0; stage.style.height = ''; applyZoom(); }
        const centre = () => [stage.clientWidth / 2, stage.clientHeight / 2];
        const local = e => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
        $('.mv-zin').addEventListener('click', () => zoomAt(1.6, ...centre()));
        $('.mv-zout').addEventListener('click', () => zoomAt(1 / 1.6, ...centre()));
        $('.mv-zreset').addEventListener('click', resetZoom);
        // Expand: the whole viewer (title, slider, map) becomes a full-window overlay, CSS only so it works on an iPhone
        // too; the map is sized to fit the window from its own aspect ratio (--mv-aspect, set when a frame loads).
        const fullBtn = $('.mv-zfull');
        function setExpanded(on) {
            if (on) setSheet(false);
            root.classList.toggle('cmw-expanded', on);
            document.body.classList.toggle('cmw-expand-open', on);
            fullBtn.innerHTML = on ? '&#10005; Close' : '&#10530; Expand';
            fullBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
            fullBtn.setAttribute('aria-label', on ? 'Close the expanded view' : 'Expand the map to fill the screen');
            resetZoom();
            if (on) requestAnimationFrame(() => { fitExpanded(); requestAnimationFrame(tallOnPhone); });
        }
        // room left under the title and above the control strip, so the whole map fits without scrolling
        function fitExpanded() {
            if (!root.classList.contains('cmw-expanded')) return;
            const top = stage.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
            const below = bar.offsetHeight + 8;
            root.style.setProperty('--mv-avail', Math.max(240, window.innerHeight - top - below - 16) + 'px');
            syncOverlay();   // the map just changed size
        }
        // phone held upright: a wide map fitted to the screen width is no bigger than before, so make it as tall as the
        // screen allows and let it be dragged sideways (it is zoomed in, so a drag pans), starting a little left of centre
        const portraitPhone = window.matchMedia('(orientation: portrait) and (max-width: 700px)');
        function tallOnPhone() {
            if (!root.classList.contains('cmw-expanded') || !portraitPhone.matches) return;
            const ih = img.offsetHeight, iw = img.offsetWidth, H = Math.min(parseFloat(root.style.getPropertyValue('--mv-avail')) || window.innerHeight * 0.58, 720);   // all the height left above the control strip
            if (!ih || H < ih * 1.15) return;
            stage.style.height = H + 'px';
            Z.s = H / ih; Z.y = 0;
            Z.x = -(iw * Z.s - stage.clientWidth) * 0.42;
            applyZoom();
        }
        window.addEventListener('resize', () => {
            if (!root.classList.contains('cmw-expanded')) return;
            resetZoom(); fitExpanded();
            requestAnimationFrame(tallOnPhone);
        });
        // a tap on the image (not a drag, not on a button) expands it
        stage.addEventListener('click', e => {
            if (root.classList.contains('cmw-expanded') || moved || Z.s !== 1) return;
            if (e.target.closest('.mv-zoom, .mv-fail, button, a')) return;
            setExpanded(true);
        });
        fullBtn.addEventListener('click', () => setExpanded(!root.classList.contains('cmw-expanded')));
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && root.classList.contains('cmw-expanded')) setExpanded(false); });
        img.addEventListener('load', () => { if (img.naturalWidth && img.naturalHeight) root.style.setProperty('--mv-aspect', (img.naturalWidth / img.naturalHeight).toFixed(3)); });
        stage.addEventListener('wheel', e => {
            if (!(e.ctrlKey || e.metaKey)) return;          // plain scrolling still scrolls the page
            e.preventDefault();
            zoomAt(Math.exp(-e.deltaY * 0.01), ...local(e));
        }, { passive: false });
        stage.addEventListener('dblclick', e => {
            if (e.target.closest('.mv-zoom')) return;
            if (Z.s !== 1) resetZoom(); else zoomAt(2.5, ...local(e));
        });
        stage.addEventListener('pointerdown', e => {
            if (e.target.closest('.mv-zoom')) return;
            pointers.set(e.pointerId, [e.clientX, e.clientY]);
            moved = false;
            if (pointers.size === 2) {
                const [a, b] = [...pointers.values()];
                pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) };
                panFrom = null;
            } else if (Z.s > 1) {
                panFrom = { x: e.clientX, y: e.clientY, zx: Z.x, zy: Z.y };
                try { stage.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
            }
        });
        stage.addEventListener('pointermove', e => {
            if (!pointers.has(e.pointerId)) return;
            pointers.set(e.pointerId, [e.clientX, e.clientY]);
            if (pinch && pointers.size === 2) {
                const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
                const bb = stage.getBoundingClientRect();
                zoomAt(d / pinch.d, (a[0] + b[0]) / 2 - bb.left, (a[1] + b[1]) / 2 - bb.top);
                pinch.d = d;
                moved = true;
            } else if (panFrom && Z.s > 1) {
                if (Math.abs(e.clientX - panFrom.x) + Math.abs(e.clientY - panFrom.y) > 3) moved = true;
                Z.x = panFrom.zx + (e.clientX - panFrom.x);
                Z.y = panFrom.zy + (e.clientY - panFrom.y);
                applyZoom();
            }
        });
        const endPointer = e => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; if (!pointers.size) panFrom = null; };
        stage.addEventListener('pointerup', endPointer);
        stage.addEventListener('pointercancel', endPointer);
        window.addEventListener('resize', applyZoom);

        // ---- side by side: both maps zoom together and scroll together ----
        let PZ = 1, pairSync = false;
        function setPairZoom(z) {
            const v0 = pairViews[0];
            const fx = v0.scrollWidth ? (v0.scrollLeft + v0.clientWidth / 2) / v0.scrollWidth : 0.5;
            const fy = v0.scrollHeight ? (v0.scrollTop + v0.clientHeight / 2) / v0.scrollHeight : 0.5;
            PZ = Math.min(6, Math.max(1, z));
            [...pairImgs, ...pairCanvases].forEach(im => { im.style.maxWidth = PZ > 1 ? 'none' : ''; im.style.setProperty('width', PZ * 100 + '%', 'important'); });
            pairViews.forEach(v => {
                v.classList.toggle('is-zoomed', PZ > 1);
                v.style.maxHeight = PZ > 1 ? '75vh' : '';
                v.scrollLeft = fx * v.scrollWidth - v.clientWidth / 2;
                v.scrollTop = fy * v.scrollHeight - v.clientHeight / 2;
            });
        }
        $('.mv-pzin').addEventListener('click', () => setPairZoom(PZ * 1.6));
        $('.mv-pzout').addEventListener('click', () => setPairZoom(PZ / 1.6));
        $('.mv-pzreset').addEventListener('click', () => setPairZoom(1));
        pairViews.forEach((v, k) => {
            const o = pairViews[1 - k];
            v.addEventListener('scroll', () => {
                if (pairSync) return;
                pairSync = true;
                const mx = v.scrollWidth - v.clientWidth, my = v.scrollHeight - v.clientHeight;
                o.scrollLeft = mx > 0 ? v.scrollLeft / mx * (o.scrollWidth - o.clientWidth) : 0;
                o.scrollTop = my > 0 ? v.scrollTop / my * (o.scrollHeight - o.clientHeight) : 0;
                requestAnimationFrame(() => { pairSync = false; });
            });
            v.addEventListener('wheel', e => {
                if (!(e.ctrlKey || e.metaKey)) return;
                e.preventDefault();
                setPairZoom(PZ * Math.exp(-e.deltaY * 0.01));
            }, { passive: false });
            v.addEventListener('dblclick', () => setPairZoom(PZ > 1 ? 1 : 2.5));
            let drag = null;   // mouse drag to pan (touch scrolls natively)
            v.addEventListener('pointerdown', e => {
                if (e.pointerType !== 'mouse' || PZ <= 1) return;
                drag = { x: e.clientX, y: e.clientY, l: v.scrollLeft, t: v.scrollTop };
                try { v.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
            });
            v.addEventListener('pointermove', e => {
                if (!drag) return;
                v.scrollLeft = drag.l - (e.clientX - drag.x);
                v.scrollTop = drag.t - (e.clientY - drag.y);
            });
            const end = () => { drag = null; };
            v.addEventListener('pointerup', end);
            v.addEventListener('pointercancel', end);
        });

        // swipe on the image: left = next, right = previous (only when not zoomed; zoomed, a drag moves the image)
        let sx = null;
        stage.addEventListener('touchstart', e => { sx = e.touches.length === 1 && Z.s === 1 ? e.touches[0].clientX : null; }, { passive: true });
        stage.addEventListener('touchend', e => {
            if (sx == null || view.hours.length < 2 || Z.s > 1) return;
            const dx = e.changedTouches[0].clientX - sx;
            sx = null;
            if (Math.abs(dx) > 50) { stop(); const d = dx < 0 ? 1 : -1; show(idx + d, { dir: d }); }
        }, { passive: true });

        // keyboard: arrows step, space plays, when focus is inside the viewer
        root.addEventListener('keydown', e => {
            if (!/^(SELECT|INPUT)$/.test(e.target.tagName)) {
                if (e.key === '+' || e.key === '=') zoomAt(1.6, ...centre());
                else if (e.key === '-') zoomAt(1 / 1.6, ...centre());
                else if (e.key === '0') resetZoom();
            }
            if (view.hours.length < 2 || /^(SELECT|INPUT)$/.test(e.target.tagName) && e.key === ' ') return;
            if (e.key === 'ArrowLeft') { e.preventDefault(); stop(); show(idx - 1, { dir: -1 }); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); stop(); show(idx + 1); }
        });

        renderGuide();
        renderSelectors();
        load();
    }

    window.CMWViewer = { mount };
}());
