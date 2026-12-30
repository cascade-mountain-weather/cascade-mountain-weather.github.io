// Homepage leaderboard: one drifting line with the top three areas of every category, and a button that swaps it for one row per category with the top five.
// Data: assets/data/live_conditions.json (hourly). Each area is represented by its best single station. Snowfall is depth now minus depth 24 h ago
// (end minus start), floored at 0.
(function () {
    const el = document.getElementById('snow-leaders');
    if (!el) return;
    const base = el.dataset.base || '';
    const MAX_SNOW_IN = 60;   // a 24 h depth rise above this is a sensor error, not snow
    const DENSITY_MIN_SNOW_IN = 2;   // with less new snow than this, an inch of sensor noise or settling swamps the density estimate
    const has = v => v !== null && v !== undefined;
    const newSnow = s => (!has(s.depth_change_24h_in) || s.depth_change_24h_in > MAX_SNOW_IN) ? null : Math.max(0, s.depth_change_24h_in);
    const EXCLUDE = ['Camp Muir'];   // far above the ski areas (about 10,000 ft), so it would nearly always win the cold ranking

    const RANKINGS = [
        { id: 'snow', label: 'Snowfall', sub: 'last 24 h', digits: 0, unit: 'in', min: 0.5, needsTrust: true,
          pick: newSnow,
          note: 'Snowfall: change in snow depth over 24 hours (now minus 24 hours ago, so settling does not inflate it), the station with the most in each area. Melt and settling can hide some new snow.' },
        { id: 'snow5', label: '5-Day', sub: 'snowfall', digits: 0, unit: 'in', min: 0.5, needsTrust: true, key: 'snow_5d_in',
          pick: s => (!has(s.snow_5d_in) || s.snow_5d_in > 5 * MAX_SNOW_IN) ? null : s.snow_5d_in,
          note: 'Five-day snowfall: the sum of each daily rise in snow depth over the last 5 days, the station with the most in each area. Melt and settling can hide some new snow.' },
        { id: 'precip', label: 'Precip', sub: 'last 24 h', digits: 2, unit: 'in', min: 0.05,
          pick: s => has(s.precip_24h_in) ? s.precip_24h_in : null,
          note: 'Precipitation: liquid water over 24 hours (rain or snow), the station with the most in each area.' },
        // Liquid over depth at one station: the one with the most new snow in the area that also measures precipitation. Lightest snow ranks first.
        // Rain or settling can push the ratio past anything snow does, so a value over 100% is dropped rather than shown.
        { id: 'density', label: 'Density', sub: 'lightest, 24 h', digits: 0, unit: '%', asc: true, needsTrust: true, by: newSnow, empty: 'Not enough new snow to estimate',
          pick: s => {
              const snow = newSnow(s);
              if (snow === null || snow < DENSITY_MIN_SNOW_IN || !(s.precip_24h_in >= 0.05)) return null;
              const pct = s.precip_24h_in / snow * 100;
              return pct > 100 ? null : pct;
          },
          note: 'Snow density estimate: 24-hour precipitation divided by 24-hour snowfall at the same station, lightest first. Needs at least 2 inches of new snow. Rain, settling and melt make it read high.' },
        { id: 'cold', label: 'Coldest', sub: 'right now', digits: 0, unit: '°F', asc: true, empty: 'No temperatures reported',
          pick: s => has(s.temp_f) ? s.temp_f : null,
          note: 'Coldest: the latest air temperature at the coldest station in each area.' },
    ];

    // The ranked areas are the nine "Areas We Cover" (from _data/area_pages.yml); each pools the stations of its live-conditions areas
    // (Snoqualmie Pass is Snoqualmie West, Central, East and Alpental), and links to its own page under /tools/.
    let covered = [];
    try { covered = JSON.parse(document.getElementById('sl-areas').textContent); } catch (e) { /* no areas: nothing to rank */ }

    // Each area is represented by its single best station for the ranking (most snow, most precipitation, coldest), and the pill names that station.
    // A ranking with `by` picks the station with the highest `by` instead.
    // Only snowfall skips stations whose data is flagged, because the flags are about snow depth sensors; temperature and precipitation are used as reported.
    function rank(data, r) {
        const out = [];
        covered.forEach(c => {
            const stations = data.areas.filter(a => c.stations.indexOf(a.id) >= 0).reduce((acc, a) => acc.concat(a.stations), []);
            let best = null;
            stations.forEach(s => {
                if (EXCLUDE.indexOf(s.label) >= 0) return;
                if (r.needsTrust && !(s.trust && s.trust.ok)) return;
                const v = r.pick(s);
                if (v === null) return;
                const k = r.by ? r.by(s) : r.asc ? -v : v;
                if (!best || k > best.k) best = { s, v, k };
            });
            if (!best || (has(r.min) && best.v < r.min)) return;
            const dupe = stations.filter(x => x.label === best.s.label).length > 1;   // two stations with one name (NWAC and SNOTEL Paradise)
            out.push({ area: { name: c.name, slug: c.slug }, val: best.v, site: best.s.label + (dupe ? ` (${best.s.network})` : '') });
        });
        return out.sort((x, y) => r.asc ? x.val - y.val : y.val - x.val).slice(0, 5);
    }
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    function item(e, i, r) {
        const href = `${base}/tools/${e.area.slug}.html`;
        const val = e.val.toFixed(r.digits).replace('-', '−');
        return `<a class="sl-item${i < 3 ? ' sl-item--top' : ''}${i === 0 ? ' sl-item--first' : ''}" href="${esc(href)}"><span class="sl-main"><span class="sl-rank">#${i + 1}</span>` +
            `<span class="sl-name">${esc(e.area.name)}</span><span class="sl-val">${val}<small>${r.unit}</small></span></span><span class="sl-site">${esc(e.site)}</span></a>`;
    }

    fetch(el.dataset.src, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(data => {
        // A ranking with nothing to show (no snow, no rain) says so, so the rows stay put from day to day.
        // A ranking whose field the data file does not carry yet is left out until the collector has written it.
        const known = r => !r.key || data.areas.some(a => a.stations.some(s => r.key in s));
        const ranked = RANKINGS.filter(known).map(r => ({ r, list: rank(data, r) }));
        const rows = ranked.map(({ r, list }) => {
            return `<div class="sl-row" data-id="${r.id}"><div class="sl-label" title="${esc(r.note)}">${r.label}<small>${r.sub}</small></div>` +
                `<div class="sl-items">${list.length ? list.map((e, i) => item(e, i, r)).join('') : `<span class="sl-empty">${r.empty || 'None right now'}</span>`}</div></div>`;
        }).join('');
        const rowsEl = el.querySelector('.sl-rows'), ticker = el.querySelector('.sl-ticker'), toggle = el.querySelector('.sl-toggle');
        rowsEl.innerHTML = rows;
        ticker.innerHTML = ranked.filter(x => x.list.length).map(({ r, list }) =>
            `<span class="sl-tag">${r.label} <small>${r.sub}</small></span>${list.slice(0, 3).map((e, i) => item(e, i, r)).join('')}`).join('')
            || '<span class="sl-empty">Nothing to rank right now</span>';
        ticker.querySelectorAll('a').forEach(a => { a.tabIndex = -1; });   // the same links are in the rows; keyboard users open those
        toggle.addEventListener('click', () => {
            const open = rowsEl.hidden;
            rowsEl.hidden = !open; ticker.hidden = open;
            toggle.setAttribute('aria-expanded', String(open));
            layout();   // widths can only be measured while a row is showing
        });
        el.hidden = false;

        // The one-line view and the rows behave the same. Rows never wrap. A row whose pills fit just sits there. One that does not fit (always on a phone, and on a narrow desktop
        // window for long names) drifts right to left in a loop by moving its scroll position, so it is also an ordinary scrollable row.
        // Any click, touch, scroll or key press in it stops the drift and leaves it for the reader to scroll by hand; it starts drifting again
        // after IDLE_MS with no further interaction. The mouse pointer resting on a row also holds it. With reduced motion it never drifts.
        const SPEED_PX_S = 35, IDLE_MS = 8000;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)');
        const canHover = matchMedia('(hover: hover)').matches;
        const rowStates = Array.from(el.querySelectorAll('.sl-items')).map(box => ({ box, plain: box.innerHTML, active: false, stopped: false, hover: false, pos: 0, setW: 0, last: 0, idle: null }));
        function stopRow(st) {
            st.stopped = true; st.box.classList.add('sl-stopped');
            clearTimeout(st.idle);
            st.idle = setTimeout(() => { st.stopped = false; st.box.classList.remove('sl-stopped'); st.pos = st.box.scrollLeft; }, IDLE_MS);
        }
        function layout() {
            rowStates.forEach(st => {
                const box = st.box;
                clearTimeout(st.idle); st.stopped = false; st.active = false;
                box.classList.remove('sl-auto', 'sl-stopped', 'sl-swipe');
                box.innerHTML = st.plain; box.scrollLeft = 0;
                if (box.scrollWidth <= box.clientWidth + 1) return;   // fits: leave it still
                if (reduced.matches) { box.classList.add('sl-swipe'); return; }
                const set = `<span class="sl-set">${st.plain}</span>`;
                box.innerHTML = `<span class="sl-marq">${set}${set.replace('class="sl-set"', 'class="sl-set" aria-hidden="true"')}</span>`;
                box.querySelectorAll('.sl-set[aria-hidden] a').forEach(a => { a.tabIndex = -1; });
                st.setW = box.querySelector('.sl-set').getBoundingClientRect().width;
                st.pos = 0; st.last = 0; st.active = true;
                box.classList.add('sl-auto');
            });
        }
        rowStates.forEach(st => {
            const box = st.box;
            ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(ev => box.addEventListener(ev, () => { if (st.active) stopRow(st); }, { passive: true }));
            box.addEventListener('focusin', () => { if (st.active) stopRow(st); });
            box.addEventListener('scroll', () => {
                if (!st.active) return;
                if (Math.abs(box.scrollLeft - st.last) > 1.5) {   // moved by the reader, not by the drift
                    stopRow(st);
                    if (box.scrollLeft >= st.setW) box.scrollLeft -= st.setW;   // keep the loop seamless when scrolling by hand
                    st.pos = st.last = box.scrollLeft;
                }
            }, { passive: true });
            if (canHover) { box.addEventListener('mouseenter', () => { st.hover = true; }); box.addEventListener('mouseleave', () => { st.hover = false; st.pos = box.scrollLeft; }); }
        });
        let lastTs = null;
        function tick(ts) {
            const dt = lastTs === null ? 0 : Math.min(0.1, (ts - lastTs) / 1000);
            lastTs = ts;
            if (!document.hidden) rowStates.forEach(st => {
                if (!st.active || st.stopped || st.hover) return;
                st.pos += SPEED_PX_S * dt;
                if (st.pos >= st.setW) st.pos -= st.setW;
                st.box.scrollLeft = st.pos; st.last = st.box.scrollLeft;
            });
            requestAnimationFrame(tick);
        }
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(layout, 200); });
        layout();
        requestAnimationFrame(tick);
    }).catch(err => { el.hidden = true; console.error('Snowfall leaders failed:', err); });
})();
