// Homepage leaderboard: three stacked rows, each naming the five areas that lead in snowfall, precipitation and cold. Top three are bold, fourth and fifth smaller.
// Data: assets/data/live_conditions.json (hourly). Area value = median of that area's trusted stations, so one odd sensor or a low
// elevation base station does not decide the ranking. Snowfall is depth now minus depth 24 h ago (end minus start), floored at 0.
(function () {
    const el = document.getElementById('snow-leaders');
    if (!el) return;
    const base = el.dataset.base || '';
    const MAX_SNOW_IN = 60;   // a 24 h depth rise above this is a sensor error, not snow
    const has = v => v !== null && v !== undefined;
    const median = a => { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

    const RANKINGS = [
        { id: 'snow', label: 'Snowfall', sub: 'last 24 h', digits: 0, unit: 'in', min: 0.5,
          pick: s => (!has(s.depth_change_24h_in) || s.depth_change_24h_in > MAX_SNOW_IN) ? null : Math.max(0, s.depth_change_24h_in),
          note: 'Snowfall: change in snow depth over 24 hours (now minus 24 hours ago, so settling does not inflate it), median of each area’s stations. Melt and settling can hide some new snow.' },
        { id: 'precip', label: 'Precip<span class="sl-long">itation</span>', sub: 'last 24 h', digits: 2, unit: 'in', min: 0.05,
          pick: s => has(s.precip_24h_in) ? s.precip_24h_in : null,
          note: 'Precipitation: liquid water over 24 hours (rain or snow), median of each area’s stations.' },
        { id: 'cold', label: 'Coldest', sub: 'right now', digits: 0, unit: '°F', asc: true,
          pick: s => has(s.temp_f) ? s.temp_f : null,
          note: 'Coldest: the latest air temperature, median of each area’s stations. Areas with higher stations run colder.' },
    ];

    // The ranked areas are the nine "Areas We Cover" (from _data/area_pages.yml); each pools the stations of its live-conditions areas
    // (Snoqualmie Pass is Snoqualmie West, Central, East and Alpental), and links to its own page under /tools/.
    let covered = [];
    try { covered = JSON.parse(document.getElementById('sl-areas').textContent); } catch (e) { /* no areas: nothing to rank */ }

    function rank(data, r) {
        const out = [];
        covered.forEach(c => {
            const stations = data.areas.filter(a => c.stations.indexOf(a.id) >= 0).reduce((acc, a) => acc.concat(a.stations), []);
            const v = stations.filter(s => s.trust && s.trust.ok).map(r.pick).filter(x => x !== null);
            if (!v.length) return;
            const val = median(v);
            if (!has(r.min) || val >= r.min) out.push({ area: { name: c.name, slug: c.slug }, val });
        });
        return out.sort((x, y) => r.asc ? x.val - y.val : y.val - x.val).slice(0, 5);
    }
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    function item(e, i, r) {
        const href = `${base}/tools/${e.area.slug}.html`;
        const val = e.val.toFixed(r.digits).replace('-', '−');
        return `<a class="sl-item${i < 3 ? ' sl-item--top' : ''}${i === 0 ? ' sl-item--first' : ''}" href="${esc(href)}"><span class="sl-rank">#${i + 1}</span>` +
            `<span class="sl-name">${esc(e.area.name)}</span><span class="sl-val">${val}<small>${r.unit}</small></span></a>`;
    }

    fetch(el.dataset.src, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(data => {
        // A ranking with nothing to show (no snow, no rain) says so, so the rows stay put from day to day.
        const rows = RANKINGS.map(r => {
            const list = rank(data, r);
            return `<div class="sl-row" data-id="${r.id}"><div class="sl-label" title="${esc(r.note)}">${r.label}<small>${r.sub}</small></div>` +
                `<div class="sl-items">${list.length ? list.map((e, i) => item(e, i, r)).join('') : `<span class="sl-empty">${r.id === 'cold' ? 'No temperatures reported' : 'None right now'}</span>`}</div></div>`;
        }).join('');
        el.querySelector('.sl-rows').innerHTML = rows;
        el.hidden = false;

        // Rows never wrap. A row whose five pills fit just sits there; one that does not fit (always the case on a phone, and on a
        // narrow desktop window for long names) scrolls right to left in a loop. A touch (or the pointer hovering) pauses it,
        // and it starts again a few seconds after the touch or when something else is touched. With reduced motion it does not move
        // and the row can be swiped by hand.
        const SPEED_PX_S = 35, RESUME_MS = 6000;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)');
        const rowEls = Array.from(el.querySelectorAll('.sl-items'));
        const plain = rowEls.map(r => r.innerHTML);
        let paused = null, resumeTimer = null;
        function resume() { clearTimeout(resumeTimer); if (paused) { paused.classList.remove('sl-paused'); paused = null; } }
        function layout() {
            resume();
            rowEls.forEach((box, i) => {
                box.classList.remove('sl-scrolling');
                box.innerHTML = plain[i];
                if (box.scrollWidth <= box.clientWidth + 1) return;   // fits: leave it still
                if (reduced.matches) { box.classList.add('sl-swipe'); return; }
                const set = `<span class="sl-set">${plain[i]}</span>`;
                box.innerHTML = `<span class="sl-marq">${set}${set.replace('class="sl-set"', 'class="sl-set" aria-hidden="true"')}</span>`;
                box.querySelectorAll('.sl-set[aria-hidden] a').forEach(a => { a.tabIndex = -1; });
                const marq = box.firstElementChild;
                marq.style.setProperty('--sl-dur', Math.max(12, marq.firstElementChild.getBoundingClientRect().width / SPEED_PX_S).toFixed(1) + 's');
                box.classList.add('sl-scrolling');
            });
        }
        rowEls.forEach(box => {
            box.addEventListener('pointerdown', () => { resume(); if (box.classList.contains('sl-scrolling')) { paused = box; box.classList.add('sl-paused'); resumeTimer = setTimeout(resume, RESUME_MS); } });
            box.addEventListener('focusin', () => { resume(); if (box.classList.contains('sl-scrolling')) { paused = box; box.classList.add('sl-paused'); } });
            box.addEventListener('focusout', resume);
        });
        document.addEventListener('pointerdown', e => { if (paused && !paused.contains(e.target)) resume(); });
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(layout, 200); });
        layout();
    }).catch(err => console.error('Snowfall leaders failed:', err));
})();
