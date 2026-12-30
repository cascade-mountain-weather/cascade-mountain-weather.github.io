// Long-term outlook pages: the charts, in the shared viewer (assets/model-viewer.js). <div id="viewer" data-page="...">:
//   extended   sub-seasonal page: ECMWF weekly averages, CPC 6-10 and 8-14 day outlooks, weather regimes
//   seasonal   seasonal page: ECMWF SEAS5 three-month seasons, CPC three-month outlook
//   indices    teleconnections and tea leaves pages: MJO and PNA forecasts (data-ours="1" adds our own MJO chart)
// Data: assets/data/outlook_links.json, written daily by scripts/outlook_links.py (the image addresses; the images load straight
// from ECMWF, CC BY 4.0), and assets/data/subseasonal/manifest.json (regime figures, saved each Wednesday by
// scripts/fetch_subseasonal.py). Charts whose data file is missing are left out of the list.
(function () {
    'use strict';
    const BASE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');
    const root = document.getElementById('viewer');
    if (!root || !window.CMWViewer) return;
    const PAGE = root.dataset.page;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dt = s => new Date(s);
    const md = d => `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
    const CPC = 'https://www.cpc.ncep.noaa.gov/products/';
    const ECMWF = 'https://charts.ecmwf.int/';
    const CREDIT = '. &copy; ECMWF, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>';

    // What each chart shows, in plain language. Written from the charts themselves and ECMWF's descriptions.
    const HOW = {
        extended: {
            precip: 'Shading is how the week&rsquo;s total precipitation differs from the model&rsquo;s climatological median, in mm: browns drier, greens wetter. Contours show how spread out the ensemble members are: green means they agree, purple means they do not.',
            temp: 'Shading is the weekly average temperature compared with the model&rsquo;s climatological median, in &deg;C: blues colder, reds warmer. Contours are the same ensemble-spread measure.',
            z500: 'The weekly average height of the 500 hPa surface compared with normal. A ridge (higher than normal) tends to bring dry, mild weather to the Northwest; a trough (lower) tends to bring cooler, wetter weather.',
        },
        seasonal: {
            t850: 'The chance that the three-month average temperature at about 5,000 ft (850 hPa) falls in its most likely third (tercile) of the 1993&ndash;2016 climate. Reds favor warmer than normal, blues colder, white means no clear signal. The map is global; zoom in on the Pacific Northwest.',
            rain: 'The same idea for precipitation: the chance the three-month total falls in its most likely category. See the legend on the chart for which colors mean wetter and which drier.',
            z500: 'The three-month average pattern of 500 hPa heights. Ridges and troughs steer the storm track, so a persistent trough near the coast favors a wetter, cooler Northwest.',
        },
    };
    const WARN = {
        extended: 'ECMWF labels these extended-range weekly maps experimental. Skill falls off quickly after week 2, so read them as shifts in the odds, not a forecast.',
        seasonal: 'Seasonal forecasts say little about any one storm. They can tilt the odds for a whole season; they cannot say when the snow will fall.',
    };

    // Names of the frames: weeks (sub-seasonal) or three-month seasons
    function weekLabel(base, valid) {
        const end = dt(valid), start = new Date(end.getTime() - 7 * 864e5);
        const lead = Math.max(1, Math.ceil((end - dt(base)) / (7 * 864e5)));
        return { tick: `Week ${lead}`, main: `${md(start)}–${md(end)}` };
    }
    function seasonLabel(base, valid) {
        const m = dt(valid).getUTCMonth(), ms = [0, 1, 2].map(k => (m + k) % 12), y = dt(valid).getUTCFullYear();
        return { tick: ms.map(k => 'JFMAMJJASOND'[k]).join(''), main: `${MON[ms[0]]}–${MON[ms[2]]} ${y}${ms[2] < ms[0] ? '/' + String((y + 1) % 100).padStart(2, '0') : ''}` };
    }
    const runLabel = (base, noun) => { const d = dt(base); return `${noun} run of ${WD[d.getUTCDay()]} ${md(d)}, ${String(d.getUTCHours()).padStart(2, '0')}Z.`; };

    const PRODUCTS = {};   // key: { label, group, note, options and optionLabel (a second choice, optional), view(choice) }

    // ---- ECMWF charts: one frame per week or season. Each map follows the slider, or stays on one week or season ----
    function ecmwf(data, kind) {
        const grp = data && data[kind];
        if (!grp || !grp.products) return;
        const ext = kind === 'extended', name = ext ? weekLabel : seasonLabel;
        Object.keys(grp.products).forEach(id => {
            const p = grp.products[id], run = dt(p.base_time || grp.base_time), text = f => name(run, f.valid);
            if (!p.frames || !p.frames.length) return;
            const byHour = new Map(p.frames.map(f => [(dt(f.valid) - run) / 3600e3, f]));
            const options = { slider: 'Follow the slider' };
            p.frames.forEach(f => { options[f.valid.slice(0, 10)] = `${text(f).tick}, ${text(f).main}`; });
            PRODUCTS['ec_' + id] = {
                label: p.label, group: ext ? 'ECMWF weekly averages' : 'ECMWF seasonal (SEAS5)', note: ext ? 'Weeks 1 to 6' : 'Three-month seasons', optionLabel: ext ? 'Week' : 'Season', options,
                view(which) {
                    const fixed = p.frames.find(f => f.valid.slice(0, 10) === which);
                    return {
                        title: `ECMWF ${ext ? 'extended range' : 'seasonal (SEAS5)'}: ${p.label}${fixed ? ', ' + options[which] : ''}`,
                        area: 'ec-' + kind, tag: fixed ? options[which] : '', runs: [run], runExact: true,
                        hours: fixed ? [null] : [...byHour.keys()],
                        urlFor: (r, h) => (fixed || byHour.get(h)).url,
                        timeText: h => { const x = text(byHour.get(h)); return { main: `${x.tick}: ${x.main}`, sub: '', tick: x.tick }; },
                        frameScale: 2,
                        runText: `${runLabel(run, ext ? 'ECMWF extended-range' : 'ECMWF SEAS5')} ${ext ? 'Experimental; little skill after week 2.' : 'Odds for a season, not for any one storm.'}`,
                        fallbackUrl: ECMWF,
                        info: { what: HOW[kind][id] || '', how: WARN[kind], source: 'ECMWF OpenCharts', sourceUrl: ECMWF, credit: CREDIT },
                    };
                },
            };
        });
    }

    // ---- one image, always at the same address ----
    const single = (label, group, url, info, more) => ({
        label, group,
        view: () => Object.assign({ title: label, hours: [null], urlFor: () => url, fallbackUrl: info.sourceUrl, latestNote: 'Always the most recent one. The dates are printed on the chart.', info }, more),
    });
    const fresh = url => url + '?d=' + Math.floor(Date.now() / 216e5);   // CPC replaces its files in place: ask again every 6 hours

    const NOAA = 'NOAA Climate Prediction Center';
    function cpcOutlooks() {
        const DAYS = { 610: '6–10 days', 814: '8–14 days' };
        [['temp', 'Temperature outlook'], ['prcp', 'Precipitation outlook']].forEach(([v, label]) => {
            PRODUCTS['cpc_' + v] = {
                label, group: NOAA, note: '6–10 and 8–14 days, PNA', optionLabel: 'Days ahead', options: DAYS,
                view: d => ({
                    title: `CPC ${DAYS[d]}: ${label.toLowerCase()}`, name: 'CPC ' + label.toLowerCase(), tag: DAYS[d], area: 'cpc', hours: [null],
                    urlFor: () => fresh(`${CPC}predictions/${d}day/${d}${v}.new.gif`),
                    fallbackUrl: CPC + 'predictions/610day/', latestNote: 'Always the most recent one. The dates are printed on the map.',
                    info: { what: 'The probability of above or below normal temperature or precipitation. Colors show the favored category and how strongly, not how much.', source: NOAA, sourceUrl: CPC + 'predictions/610day/' },
                }),
            };
        });
        PRODUCTS.pna_gefs = pnaGefs(NOAA);
    }
    const pnaGefs = group => single('PNA forecast (GEFS ensemble)', group, fresh(CPC + 'precip/CWlink/pna/pna.gefs.fcst.png'), {
        what: 'The observed PNA index over the past months, then the GEFS ensemble forecast.', how: 'A positive PNA favors a ridge over the West, a negative one a trough.',
        source: NOAA, sourceUrl: CPC + 'precip/CWlink/pna/pna.shtml',
    });
    function cpcSeason() {
        const info = { what: 'The CPC three-month outlook for the first lead period (the next three-month season): the odds of above or below normal.', source: NOAA, sourceUrl: CPC + 'predictions/long_range/seasonal.php' };
        PRODUCTS.cpc_temp = single('CPC temperature outlook', NOAA, fresh(CPC + 'predictions/long_range/lead01/off01_temp.gif'), info, { area: 'cpc' });
        PRODUCTS.cpc_prcp = single('CPC precipitation outlook', NOAA, fresh(CPC + 'predictions/long_range/lead01/off01_prcp.gif'), info, { area: 'cpc' });
    }

    // ---- weather regimes ----
    const REGIMES = {
        cfs_regimes: ['Regime forecast (CFSv2)', 'Each column is a day being forecast and each row is how many days ahead the forecast was made. Colors show which of four large-scale patterns the 48-member CFSv2 ensemble favors (Pacific Ridge, Pacific Trough, Greenland High, West Coast Ridge); darker means more members agree. Read up a column to see how the forecast for one day changes as it gets closer. A Pacific Trough is the stormy, wetter pattern for the Northwest; a West Coast Ridge is the dry, mild one.'],
        wr_precip: ['What each regime means: precipitation', 'What each regime tends to do to precipitation: the average departure from normal when that regime is in place (browns drier, greens wetter).'],
        wr_temp: ['What each regime means: temperature', 'The average departure from normal temperature when each regime is in place.'],
        wc_precip: ['West Coast patterns: precipitation', 'Each column is one of 16 weather regimes (WR1 to WR16). The small maps on top show the typical precipitation anomaly when that regime occurs, and the shading below is the NCEP ensemble probability of that regime in each week, so a dark block in a column means that regime is likely that week. Match the likely regimes to their maps to see whether the week leans wet or dry.'],
        wc_temp: ['West Coast patterns: temperature', 'The same 16 weather regimes with the typical temperature anomaly on top and the weekly probability of each regime below.'],
    };
    const REGIME_WHAT = 'Instead of forecasting each storm, regime forecasts ask which large-scale pattern, such as a Pacific trough or a West Coast ridge, is most likely over the coming weeks, and what each pattern usually means for Northwest precipitation and temperature.';
    function regimes(m) {
        const upd = m && m.updated ? dt(m.updated.replace('Z', ':00Z')) : null;
        Object.keys(REGIMES).forEach(id => {
            const f = ((m && m.figures) || []).find(x => x.id === id);
            if (!f) return;
            PRODUCTS[id] = single(REGIMES[id][0], 'Weather regimes (IRI and CW3E)', `${BASE}data/subseasonal/${f.file}?v=${(f.sha256 || '').slice(0, 8)}`,
                { what: REGIME_WHAT, how: REGIMES[id][1], source: f.source, sourceUrl: f.page },
                { title: f.title, latestNote: `Saved every Wednesday${upd ? ` (last checked ${md(upd)})` : ''}. The date printed on the figure is the one that counts.` });
        });
    }

    // ---- MJO and PNA forecasts ----
    function indices(data, rmm) {
        const ix = (data && data.indices) || {};
        const MJO = 'Inside the small circle the MJO is weak and says little. Outside it, the angle gives the phase (1 to 8), and the farther out the stronger the signal. When the American and European ensembles agree on the phase and strength, the signal is more trustworthy.';
        const ec = (key, label, group, what, how) => { const it = ix[key]; if (it) PRODUCTS['ec_' + key] = single(label, group, it.url, { what, how, source: 'ECMWF OpenCharts', sourceUrl: ECMWF, credit: CREDIT }, { latestNote: runLabel(it.base_time, 'ECMWF') }); };
        // ours only while its ECMWF run is recent: three days, the same rule the predictor uses (assets/tea-leaves.js)
        const day = rmm && /^\d{8}/.test(rmm.run) ? Date.UTC(+rmm.run.slice(0, 4), +rmm.run.slice(4, 6) - 1, +rmm.run.slice(6, 8)) : 0;
        if ((Date.now() - day) / 864e5 <= 3) {
            PRODUCTS.rmm = single('Our MJO index (used above)', 'MJO', `${BASE}data/rmm_phase.png?v=${encodeURIComponent(rmm.run)}`,
                { what: 'Our RMM index from ECMWF open data (CC-BY-4.0): analysed days in black, ensemble members in blue.', how: MJO, source: 'ECMWF open data', sourceUrl: 'https://www.ecmwf.int/en/forecasts/datasets/open-data' }, { latestNote: runLabel(day, 'Computed from the ECMWF').replace('00Z', rmm.run.slice(-3)) });
        }
        PRODUCTS.mjo_gefs = single('MJO forecast (NOAA GEFS)', 'MJO', fresh(CPC + 'precip/mjo/img/GEFS_BC.png'),
            { what: 'MJO forecast for the next two weeks (bias corrected). The thin lines are the ensemble members.', how: MJO, source: NOAA, sourceUrl: CPC + 'precip/CWlink/MJO/mjo.shtml' });
        ec('mjo', 'MJO forecast (ECMWF)', 'MJO', 'MJO forecast: ensemble members at days 1, 5, 10, 15 and 20, with the ensemble mean.', MJO);
        PRODUCTS.pna_gefs = pnaGefs('PNA');
        ec('pna', 'PNA by month (ECMWF SEAS5)', 'PNA', 'Each month shows the forecast ensemble (purple boxes) against the model&rsquo;s own climate (gray) and the observed range (yellow and orange).', 'Purple sitting above the gray favors a positive PNA that month, below it a negative one. Individual months are noisy, so look for a consistent lean.');
    }

    const getJSON = name => fetch(BASE + 'data/' + name, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([getJSON('outlook_links.json'), PAGE === 'extended' ? getJSON('subseasonal/manifest.json') : null, root.dataset.ours ? getJSON('rmm_now.json') : null]).then(([data, manifest, rmm]) => {
        let start;
        if (PAGE === 'indices') {
            indices(data, rmm);
            start = ['rmm', 'mjo_gefs', 'ec_mjo'].filter(k => PRODUCTS[k]).slice(0, 2);
        } else {
            ecmwf(data, PAGE);
            if (PAGE === 'extended') { cpcOutlooks(); regimes(manifest); } else cpcSeason();
            const at = { '#cpc': ['cpc_temp', 'cpc_prcp'], '#cw3e': ['cfs_regimes'] }[location.hash];   // the page's old section links
            start = (at || Object.keys(PRODUCTS).filter(k => /^ec_/.test(k))).filter(k => PRODUCTS[k]);
            if (!start.length) start = ['cpc_temp', 'cpc_prcp'];
            if (!at && window.innerWidth < 760) start = start.slice(0, 1);   // one chart on a phone (they are up to 1.5 MB each); the reader can add more
        }
        root.textContent = '';
        window.CMWViewer.mount(root, {
            selectors: [
                { key: 'product', label: 'Chart', list: true, options: Object.keys(PRODUCTS).map(k => ({ value: k, label: PRODUCTS[k].label, group: PRODUCTS[k].group, groupNote: PRODUCTS[k].note })) },
                { key: 'show', label: st => PRODUCTS[st.product].optionLabel || '', options: st => { const o = PRODUCTS[st.product].options || { '-': '-' }; return Object.keys(o).map(v => ({ value: v, label: o[v] })); } },
            ],
            start: start.map(product => ({ product })),
            resolve: st => PRODUCTS[st.product].view(st.show),
        });
    });
}());
