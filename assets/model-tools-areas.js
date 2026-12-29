// Area x product catalog for assets/model-viewer.js, shared by two pages (set by data-page on #viewer):
//   precip  tools/model-tools-precipitation.html       snow, precipitation, clouds
//   level   tools/model-tools-freezing-level.html      forecast soundings, freezing level and snow level
// A product belongs to the 'level' page when it has page: 'level'; everything else is 'precip'.
(function () {
    'use strict';
    const BASE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');
    const PAGE = (document.getElementById('viewer') || {}).dataset && document.getElementById('viewer').dataset.page === 'level' ? 'level' : 'precip';
    const pageOf = p => p.page || 'precip';
    let nbmData = null; // assets/data/nbm_plumes.json, written by scripts/nbm_plume.py
    let soundings = {}; // assets/data/uw_soundings/<site>.json (UW WRF forecast soundings), written by scripts/uw_soundings.py
    let plumeData = null; // assets/data/plume_live.json (NBM, HRRR, RRFS, HRDPS on shared windows), written by scripts/plume_live.py
    const pad = (n, w) => String(n).padStart(w, '0');
    const ymd = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`;
    const ymdh = d => ymd(d) + pad(d.getUTCHours(), 2);
    const range = (a, b, st) => Array.from({ length: Math.floor((b - a) / st) + 1 }, (_, i) => a + i * st);
    // Candidate model runs on a 6-hour cycle, newest first. The viewer loads the first frame of
    // each until one exists, so a run that has not posted yet falls back to the previous one.
    const utahRuns = n => {
        const step = 6 * 3600e3, base = Math.floor(Date.now() / step) * step;
        return Array.from({ length: n }, (_, i) => new Date(base - i * step));
    };
    // Utah regional map: /{YYYYMMDD}/images/models/{dir}/{prefix}_NW{YYYYMMDDHH}F###.png
    const utahMap = (dir, prefix, hours) => ({
        hours, runs: utahRuns(12), runExact: true,
        urlFor: (r, h) => `https://weather.utah.edu/${ymd(r)}/images/models/${dir}/${prefix}_NW${ymdh(r)}F${pad(h, 3)}.png`,
        fallbackUrl: 'https://weather.utah.edu/',
    });
    const CW3E = 'https://cw3e-sites.ucsd.edu/images';
    const CW3E_MAIN = 'https://cw3e.ucsd.edu/images';

    // wwrf: West-WRF meteogram panel code; utah: Utah ensemble point code;
    // basins: CW3E watershed freezing-level plots (HUC8 id).
    const AREAS = {
        'nw': { label: 'Northwest region (maps)', region: true },
        'mt-baker': { label: 'Mt. Baker (Heather Meadows)', uw: 'discl', wwrf: 'WA543', utah: 'MTB42', wn3: 'mtbaker', basins: [{ id: '17110005', label: 'Upper Skagit' }] },
        'stevens': { label: 'Stevens Pass', wwrf: 'US2', utah: 'TSTEV', wn3: 'stevens', basins: [{ id: '17110009', label: 'Skykomish (west side)' }, { id: '17020011', label: 'Wenatchee (east side)' }] },
        'snoqualmie': { label: 'Snoqualmie Pass', uw: 'ksmp', wwrf: 'I90', utah: 'SNO30', wn3: 'snoqualmie', basins: [{ id: '17110010', label: 'Snoqualmie (west side)' }, { id: '17030001', label: 'Upper Yakima (east side)' }] },
        'hurricane': { label: 'Hurricane Ridge', uw: 'dowlx', utah: 'HUR53', wn3: 'hurricane', basins: [{ id: '17110020', label: 'Dungeness-Elwha' }] },
        'mission-ridge': { label: 'Mission Ridge', utah: 'MISR', wn3: 'mission', basins: [{ id: '17020011', label: 'Wenatchee' }, { id: '17030001', label: 'Upper Yakima' }] },
        'blewett': { label: 'Blewett Pass', uw: 'lvwth', wwrf: 'US97', utah: 'MISR', wn3: 'mission', basins: [{ id: '17020011', label: 'Wenatchee' }] },
        'crystal': { label: 'Crystal Mountain', uw: 'pvc55', utah: 'CMT', wn3: 'crystal', basins: [{ id: '17110014', label: 'Puyallup' }] },
        'paradise': { label: 'Paradise (Mt. Rainier)', uw: 'pvc55', wwrf: 'MRNP', utah: 'PVC54', wn3: 'paradise', basins: [{ id: '17110015', label: 'Nisqually' }] },
        'mt-hood': { label: 'Mt. Hood (Timberline)', uw: 'heheb', utah: 'TIM59', wn3: 'timberline', basins: [{ id: '17070105', label: 'Hood River' }] },
        'white': { label: 'White Pass', uw: 'rimrk', wwrf: 'US12', utah: 'WPS45', wn3: 'whitepass', basins: [{ id: '17080004', label: 'Upper Cowlitz' }] },
        'washington': { label: 'Washington Pass', uw: 'mtwpm', wwrf: 'WA20', utah: 'WAP55', basins: [{ id: '17020009', label: 'Lake Chelan (west side)' }, { id: '17020008', label: 'Methow (east side)' }] },
    };


    // ---- NBM snowfall plume, drawn as an SVG image so it behaves like the other figures ----
    const NBM_SITE = { 'mt-baker': 'Mt. Baker', stevens: 'Stevens Pass', snoqualmie: 'Snoqualmie Pass', blewett: 'Blewett Pass',
        crystal: 'Crystal', paradise: 'Paradise', white: 'White Pass', washington: 'Washington Pass',
        hurricane: 'Hurricane Ridge', 'mission-ridge': 'Mission Ridge', 'mt-hood': 'Mt. Hood' };
    const num = (v, d) => (v == null ? '\u2013' : (+v).toFixed(d == null ? 1 : d));

    // The same plume chart the forecast posts use (assets/post-plume-map.js), for one area, as an SVG image.
    function plumeChart(areaId, product) {
        const out = window.CMWPlume && plumeData && window.CMWPlume.chartSvg(plumeData, NBM_SITE[areaId], product);
        return out ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(out.svg) : '';
    }
    const plumeInfo = what => ({
        what: `The forecast ${what} for this area from four models on one set of 6-hour windows for the next four forecast days: the National Blend of Models (bars are the median, whiskers the 25th to 75th percentile), HRRR, RRFS and HRDPS (dots). The lines below the bars are the running total.`,
        how: 'Where the dots and bars line up, the models agree. A dot far from the NBM range means one model is an outlier. HRRR and HRDPS only run 48 hours, so their dots stop early. HRDPS snowfall assumes a 10:1 ratio and values are at the nearest grid point, not corrected for elevation. This is the same plot used in the forecast posts, but live.',
        source: 'NBM, HRRR, RRFS and HRDPS, via Herbie', sourceUrl: 'https://www.weather.gov/mdl/nbm_home',
    });

    function cloudChart(areaId) {
        const svg = window.CMWCloud && window.CMWCloud.chartSvg(nbmData, NBM_SITE[areaId]);
        return svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : null;
    }

    // ---- WeatherNext 3 ensemble meteograms (aiweatherguy.com) ----
    // The chart is drawn in the browser, so there is no image to link: their page is shown cropped to the chart. The crop
    // numbers come from their layout at 1500x940 (the chart is wider there than at a normal page width). WN3_BANNER is the height of
    // the "new URL" banner over their page: set it to 0 when they take it down, or the top of the chart will be cut off.
    // If the chart still looks cut off or shifted, their layout changed: re-measure.
    const WN3_BANNER = 37;
    const WN3_CROP = { x: 429, y: 265 + WN3_BANNER, w: 1064, h: 940 - 265 - WN3_BANNER - 6 };
    const wn3Page = (id, field) => `https://aiweatherguy.com/meteograms/?city=${id}&field=${field}`;
    const wn3Field = (subs, st) => (subs[st.sub] ? st.sub : Object.keys(subs)[0]);
    const wn3Product = (word, cat, subs) => ({
        cat, needs: 'wn3', label: 'WeatherNext 3 ensemble', subLabel: 'Amount', subs,
        title: a => `${a.label}: WeatherNext 3 ensemble ${word}${a.wn3 === 'mission' && a.label !== 'Mission Ridge' ? ' (at Mission Ridge)' : ''}`,
        build: (a, st) => ({
            frame: { url: wn3Page(a.wn3, wn3Field(subs, st)), width: 1500, height: 940, crop: WN3_CROP },
            latestNote: 'Live from aiweatherguy.com. The run time is printed on the chart.',
        }),
        info: st => ({
            what: `Every member of Google&rsquo;s WeatherNext 3 AI ensemble for this area, drawn by <a href="https://aiweatherguy.com" target="_blank" rel="noopener noreferrer">aiweatherguy.com</a>. In the colored grid each row is one member and time runs left to right. The boxes below show the spread of the members at each time, and the green line is their mean.${cat === 'snow' ? ' Snowfall assumes a 10:1 ratio.' : ''}`,
            how: 'Columns that are colored in most rows mean the members agree a storm is coming then; scattered color means the timing is uncertain. Short boxes and whiskers mean higher confidence in the amount. On a phone, swipe the chart sideways, or open the full chart from the source link below.',
            source: 'aiweatherguy.com meteograms (Google WeatherNext 3)', sourceUrl: wn3Page(AREAS[st.area].wn3, wn3Field(subs, st)),
        }),
    });

    const ENSEMBLE_HOW = 'Look at the range of the ensemble members (the ensemble spread) to judge uncertainty in the forecast. A larger spread means lower confidence.';
    const UTAH = 'https://weather.utah.edu/';

    // ---- UW WRF (University of Washington Atmospheric Sciences): Washington-wide maps ----
    const uwRuns = n => {
        const step = 12 * 3600e3, base = Math.floor(Date.now() / step) * step;
        return Array.from({ length: n }, (_, i) => new Date(base - i * step));
    };
    // Deterministic: /wrfrt/data/{YYYYMMDDHH}/images_d4/wa_{var}.{FF}.0000.gif
    // Ensemble mean: /mm5rt/ensembles/{YYYYMMDDHH}/images_d3/{var}.{FF}.mean.gif
    const UW = 'https://a.atmos.washington.edu';
    const UW_SRC = { source: 'UW Atmospheric Sciences', sourceUrl: UW + '/wrfrt/' };
    // domain: 'd4' is the 1.33 km nest (posted out to 72 h; shown to 48 h), 'd3' the 4 km domain, which runs out to 120 h
    const uwDet = (v, hours, probeHour, domain) => ({
        hours, probeHour, runs: uwRuns(6), runExact: true,
        urlFor: (r, h) => `${UW}/wrfrt/data/${ymdh(r)}/images_${domain || 'd4'}/wa_${v}.${pad(h, 2)}.0000.gif`,
        fallbackUrl: UW + '/wrfrt/',
    });
    const uwEns = (v, hours, probeHour) => ({
        hours, probeHour, runs: uwRuns(6), runExact: true,
        urlFor: (r, h) => `${UW}/mm5rt/ensembles/${ymdh(r)}/images_d3/${v}.${pad(h, 2)}.mean.gif`,
        fallbackUrl: UW + '/mm5rt/ensembles/',
    });
    // ---- CW3E West-WRF 3 km snowfall maps (West Coast): runs at 00Z and 12Z, forecast hours every 6 h out to 120 ----
    // /images/snow_{W}h_map/{season}/WWRF_3km_{GFS|ECMWF}/WCQPF/{YYYYMMDDHH}/1/snow_{W}h_map__{season}__WWRF_3km_{M}__WCQPF__{YYYYMMDDHH}__1__F{HHH}.png
    // An accumulation window W exists only from forecast hour W on (a 72-hour total needs 72 hours of run).
    const cw3eRuns = n => {
        const step = 12 * 3600e3, base = Math.floor(Date.now() / step) * step;
        return Array.from({ length: n }, (_, i) => new Date(base - i * step));
    };
    const cw3eSeason = d => { const y = d.getUTCFullYear(), s = d.getUTCMonth() >= 6 ? y : y - 1; return `${s}-${s + 1}`; };
    // kind is 'snow' or 'qpf' (precipitation); the 72-hour precipitation total exists only from forecast hour 72 on
    const cw3eMap = (kind, model, w) => ({
        hours: range(w, 120, 6), probeHour: w, runs: cw3eRuns(8), runExact: true,
        urlFor: (r, h) => `${CW3E_MAIN}/${kind}_${w}h_map/${cw3eSeason(r)}/WWRF_3km_${model}/WCQPF/${ymdh(r)}/1/${kind}_${w}h_map__${cw3eSeason(r)}__WWRF_3km_${model}__WCQPF__${ymdh(r)}__1__F${pad(h, 3)}.png`,
        fallbackUrl: 'https://cw3e.ucsd.edu/',
    });
    const cw3eSnow = (model, w) => cw3eMap('snow', model, w);
    // /images/fzllevel_slp_10mwind_map/{season}/WWRF_3km_{GFS|ECMWF}/USWC2/{YYYYMMDDHH}/1/...__F{HHH}.png: every hour to 120 h for the ECMWF-driven run, every 6 h for the GFS-driven one
    // The 9 km run covers the Northeast Pacific out 10 days: /images/fzllevel_slp_10mwind_map/{season}/WWRF_9km_{GFS|ECMWF}/NEPac/...
    const cw3eFzl = (model, grid) => {
        const g = grid === '9km' ? { res: '9km', region: 'NEPac', last: 240 } : { res: '3km', region: 'USWC2', last: 120 };
        return {
            hours: model === 'ECMWF' ? range(0, g.last, 3) : range(0, g.last, 6), probeHour: 0, runs: cw3eRuns(8), runExact: true,
            urlFor: (r, h) => `${CW3E}/fzllevel_slp_10mwind_map/${cw3eSeason(r)}/WWRF_${g.res}_${model}/${g.region}/${ymdh(r)}/1/fzllevel_slp_10mwind_map__${cw3eSeason(r)}__WWRF_${g.res}_${model}__${g.region}__${ymdh(r)}__1__F${pad(h, 3)}.png`,
            fallbackUrl: 'https://cw3e.ucsd.edu/',
        };
    };
    // Point meteogram panels from the West-WRF ensemble (00Z run only, one image per run reaching 7 days).
    // kind: snow_storm_total | snow_accumulated | qpf_accumulated. The old fixed /wwrf/images/ensemble/ files stopped updating in 2026.
    const cw3ePoint = (kind, code) => ({
        hours: [null], runs: Array.from({ length: 4 }, (_, i) => new Date(Math.floor(Date.now() / 864e5) * 864e5 - i * 864e5)), runExact: true,
        urlFor: r => `${CW3E}/${kind}_meteogram/${cw3eSeason(r)}/WWRF_9km_ENS/${code}/${ymdh(r)}/1/${kind}_meteogram__${cw3eSeason(r)}__WWRF_9km_ENS__${code}__${ymdh(r)}__1__F168.png`,
        fallbackUrl: 'https://cw3e.ucsd.edu/west-wrf_ensemble_meteograms',
    });
    const cw3eStorm = code => cw3ePoint('snow_storm_total', code);
    // Watershed freezing-level plumes. CW3E dropped the fixed .../freezingLevelImages/{HUC8}_current.png files (they stopped updating on 12 Nov 2026) for one
    // image per run, named by watershed: /images/freezinglevel_ensembleplumes/v1/{GEFS_50|ECMWF_ENS}/{Watershed_Name}/{YYYYMMDDHH}/1/...__F168.png.
    // GEFS runs every 6 h, the ECMWF ensemble every 12 h; the viewer takes the newest run that has an image.
    const WS_NAME = { '17110005': 'Upper Skagit', '17110009': 'Skykomish', '17020011': 'Wenatchee', '17110010': 'Snoqualmie', '17030001': 'Upper Yakima',
        '17110020': 'Dungeness-Elwha', '17020008': 'Methow', '17110014': 'Puyallup', '17110015': 'Nisqually', '17070105': 'Middle Columbia-Hood',
        '17080004': 'Upper Cowlitz', '17020009': 'Lake Chelan' };
    const cw3eWatershed = (model, huc) => {
        const ws = (WS_NAME[huc] || huc).replace(/ /g, '_'), step = (model === 'ECMWF_ENS' ? 12 : 6) * 3600e3, base = Math.floor(Date.now() / step) * step;
        return {
            hours: [null], runs: Array.from({ length: 8 }, (_, i) => new Date(base - i * step)), runExact: true,
            urlFor: r => `${CW3E_MAIN}/freezinglevel_ensembleplumes/v1/${model}/${ws}/${ymdh(r)}/1/freezinglevel_ensembleplumes__v1__${model}__${ws}__${ymdh(r)}__1__F168.png`,
            fallbackUrl: 'https://cw3e.ucsd.edu/tools/forecasts/freezing-level-plume-diagrams/',
        };
    };
    const HOURLY48 = range(1, 48, 1), HOURLY_ENS = range(3, 84, 3);
    const ENS_NOTE = 'The ensemble mean averages every member, so it smooths out the extremes. Use it for the most likely pattern, and use the individual-member plume plots for the spread.';


    // Utah-hosted maps (HRRR, RRFS, the Utah ensemble): the total accumulated since the run start, or the amount in each 1, 6 or 24-hour window.
    // File names: {HRRR48H|HRRR24H|HRRR6H|HRRR1H|RRFS60H|RRFS24H|RRFS6H|ENSGEFSDS240H|ENSGEFSDS24H|ENSGEFSDS6H}{S snow | P precipitation}_NW{YYYYMMDDHH}F###.png
    // Other maps: {HRRR|RRFS|ENSGEFSDS}{SR snow-liquid ratio | WBZ 0.5 C wet-bulb height}, HRRRPTYPE (precipitation type).
    const ACC_LABELS = { acc: 'Accumulated since the run start', h24: '24-hour total', h6: '6-hour total', h1: '1-hour total' };   // 'h6', not 6: integer keys would sort first
    const accSet = keys => Object.fromEntries(keys.map(k => [k, ACC_LABELS[k]]));
    const UTAH_FAM = {
        hrrr: { dir: 'hrrrqsf', pre: 'HRRR', win: { acc: 'HRRR48H', h24: 'HRRR24H', h6: 'HRRR6H', h1: 'HRRR1H' }, accums: accSet(['acc', 'h24', 'h6', 'h1']), hours: range(1, 48, 1), name: 'HRRR', span: '48 hours',
                blurb: 'the HRRR, NOAA&rsquo;s hourly-updated 3 km model' },
        rrfs: { dir: 'rrfsqsf', pre: 'RRFS', win: { acc: 'RRFS60H', h24: 'RRFS24H', h6: 'RRFS6H' }, accums: accSet(['acc', 'h24', 'h6']), hours: range(1, 60, 1), name: 'RRFS', span: '60 hours', panels: true,
                blurb: 'the Rapid Refresh Forecast System (RRFS), NOAA&rsquo;s next-generation 3 km convection-allowing model' },
        ens: { dir: 'ensgefsds', pre: 'ENSGEFSDS', win: { acc: 'ENSGEFSDS240H', h24: 'ENSGEFSDS24H', h6: 'ENSGEFSDS6H' }, accums: accSet(['acc', 'h24', 'h6']), hours: range(6, 240, 6), name: 'Utah ensemble', span: '10 days', panels: true,
               blurb: 'the University of Utah snow ensemble, which combines GEFS and ECMWF ensemble members with statistical downscaling, out to 10 days' },
    };
    // The RRFS and Utah ensemble maps are one figure of four panels (control, mean, minimum, maximum) with a shared color scale.
    // We show one panel at a time, with the color scale drawn beside it. Pixels are measured on their 1912x1494 figure (1920 wide for the wet-bulb height).
    const PANELS = { mean: 'Ensemble mean', ctrl: 'Control run', min: 'Ensemble minimum', max: 'Ensemble maximum' };
    const panelCrop = which => {
        const right = which === 'mean' || which === 'max', low = which === 'min' || which === 'max';
        const x = right ? 851 : 20, tx = right ? 977 : 20;   // titles on the right are right-aligned: moved left, clear of the zoom buttons
        return {
            w: 956, h: 736,
            fits: im => im.naturalHeight === 1494 && Math.abs(im.naturalWidth - 1912) <= 12,
            parts: [
                [tx, 18, 700, 27, 0, 0, 700, 27],                       // run time (left) or valid time (right), printed over the top panels only
                [tx, low ? 766 : 45, 700, 21, 0, 27, 700, 21],          // the panel's own title
                [x, low ? 787 : 66, 826, 688, 0, 48, 826, 688],         // the map
                [1700, 205, 200, 1097, 830, 46, 126, 690],              // the color scale
            ],
        };
    };
    const panelOf = st => (PANELS[st.sub] ? st.sub : 'mean');
    const utahPanel = (f, prefix, st) => Object.assign(utahMap(f.dir, prefix, f.hours), f.panels ? { crop: panelCrop(panelOf(st)) } : {});
    const utahFam = (f, kind, st) => utahPanel(f, (f.win[st.accum] || f.win.acc) + kind, st);
    const famTitle = (f, word, accum) => `${f.name} ${word}, ${accum && accum !== 'acc' && f.win[accum] ? ACC_LABELS[accum].replace(' total', '') + ' totals' : 'accumulated through ' + f.span}`;
    const famInfo = (k, snow) => ({
        what: `Map of forecast ${snow ? 'snowfall' : 'precipitation (rain plus the water in snow)'} over the Northwest from ${UTAH_FAM[k].blurb}: either the total accumulated since the start of the run, or the amount that falls in each ${k === 'hrrr' ? '1, 6 or 24-hour' : '6 or 24-hour'} window. Plots are hosted by the University of Utah.`,
        how: (UTAH_FAM[k].panels ? 'The ensemble mean averages every member, so it is the better guide to the most likely amounts, but it smooths out the extremes. The control run is a single forecast with more detail. The minimum and maximum are the lowest and highest member at each point, so they show the range and not a storm that any one member forecasts. Choose Side by side to compare any two. ' : '')
            + (k === 'ens' ? `Use it for the longer-range pattern beyond what the HRRR and RRFS cover; totals this far out show where ${snow ? 'snow' : 'precipitation'} is favored, not a point forecast. ` : 'A single run is best in the first day or so. ')
            + 'Use the accumulated map for totals, the 24-hour map for how a storm is split across days, and the shorter windows for timing.'
            + (snow ? '' : ' Compare it with the snow map: where precipitation is high but snow is low, expect rain or a high snow level.')
            + ' Choose Side by side to put another model next to it.',
        source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
    });
    // 'Utah ensemble' already ends in the word, so it takes 'mean' and not 'ensemble mean'. Side by side names both panels.
    const vsPanel = st => (/^panel:/.test(st.vs) ? st.vs.slice(6) : null);
    const panelWord = (k, st) => {
        if (!UTAH_FAM[k].panels) return '';
        const e = k === 'ens' ? '' : 'ensemble ';
        const word = { mean: e + 'mean', ctrl: 'control run', min: e + 'minimum', max: e + 'maximum' };
        return word[panelOf(st)] + (vsPanel(st) ? ' and ' + word[vsPanel(st)] : '');
    };
    const famProduct = (k, kind, label) => ({
        cat: kind === 'S' ? 'snow' : 'precip', region: true, label, accums: UTAH_FAM[k].accums,
        subLabel: 'Map', subs: UTAH_FAM[k].panels ? PANELS : undefined, panels: UTAH_FAM[k].panels,
        title: (a, st) => famTitle(UTAH_FAM[k], (UTAH_FAM[k].panels ? panelWord(k, st) + ' ' : '') + (kind === 'S' ? 'snowfall' : 'precipitation'), st.accum),
        build: (a, st) => utahFam(UTAH_FAM[k], kind, st),
        info: famInfo(k, kind === 'S'),
    });

    // The wet-bulb height and snow-liquid ratio products choose a model first; only the ensembles have panels (`dflt` is the first model listed)
    const utahKey = (st, dflt) => (UTAH_FAM[st.model] ? st.model : dflt);
    const utahHas = (st, dflt) => !!UTAH_FAM[utahKey(st, dflt)].panels;
    const utahSubs = dflt => st => (utahHas(st, dflt) ? PANELS : null);
    const utahName = (st, dflt) => { const k = utahKey(st, dflt), w = panelWord(k, st); return UTAH_FAM[k].name + (w ? ' ' + w : ''); };

    const PRODUCTS = {
        wwrf_snow: {
            cat: 'snow',
            needs: 'wwrf',
            label: 'Snow (West-WRF)',
            title: (a, st) => `${a.label}: West-WRF ensemble ${st.sub === 'storm' ? 'storm-total' : 'accumulated'} snow`,
            subLabel: 'Snowfall',
            subs: { period: 'Forecast total', storm: 'Storm total' },
            build: (a, st) => st.sub === 'storm' ? cw3eStorm(a.wwrf) : cw3ePoint('snow_accumulated', a.wwrf),
            info: st => st.sub === 'storm' ? {
                what: 'Storm-total snowfall for this area from the West-WRF ensemble at CW3E, UC San Diego. The top-left panel is the spread of the ensemble members (box and whiskers, with the mean as a line), the lower-left panel is the chance of reaching each snowfall total, and the right panel shows every member (ECMWF-driven members on top, GFS-driven below). It is marked experimental by CW3E, runs from the 00Z cycle only, and reaches 7 days.',
                how: 'Use it for how much a single storm could add up to, rather than the running total of the whole forecast period. Read the lower-left panel for odds (for example, the chance of at least 12 inches), and the member panel to see whether the models agree on when it falls. A wide spread means low confidence. Switch to Forecast total for the period accumulation.',
                source: 'CW3E West-WRF ensemble meteograms', sourceUrl: 'https://cw3e.ucsd.edu/west-wrf_ensemble_meteograms',
            } : {
                what: 'Accumulated snowfall for this area from the West-WRF ensemble, run by the Center for Western Weather and Water Extremes (CW3E) at UC San Diego. West-WRF is a 200-member ensemble at 9 km grid spacing, run October&ndash;March. It was built for high-intensity winter precipitation, especially atmospheric rivers, and recent studies show it performs better than the GEFS and as well or better than the ECMWF ensemble (<a href="https://journals.ametsoc.org/view/journals/mwre/153/8/MWR-D-24-0136.1.xml" target="_blank" rel="noopener noreferrer">Delle Monache et al. 2025</a>).',
                how: ENSEMBLE_HOW,
                source: 'CW3E West-WRF ensemble meteograms', sourceUrl: 'https://cw3e.ucsd.edu/west-wrf_ensemble_meteograms',
            },
        },
        wwrf_qpf: {
            needs: 'wwrf',
            label: 'Precip (West-WRF)',
            title: a => `${a.label}: West-WRF ensemble accumulated precipitation`,
            build: a => cw3ePoint('qpf_accumulated', a.wwrf),
            info: {
                what: 'Accumulated precipitation (rain plus the water content of snow) for this area from the West-WRF ensemble at CW3E, UC San Diego. Same model as the snow plot; this one shows the total water, so compare the two to see how much of it falls as snow.',
                how: ENSEMBLE_HOW,
                source: 'CW3E West-WRF ensemble meteograms', sourceUrl: 'https://cw3e.ucsd.edu/west-wrf_ensemble_meteograms',
            },
        },
        utah_ens: {
            cat: 'snow',
            needs: 'utah',
            label: 'Utah 10-day ensemble',
            title: a => `${a.label}: Utah snow ensemble, 10 days`,
            build: a => ({
                runs: utahRuns(12), runExact: true,
                urlFor: r => `https://weather.utah.edu/${ymd(r)}/images/models/ensgefsds/ENSGEFSDSPL_${a.utah}${ymdh(r)}F240.png`,
                fallbackUrl: UTAH,
            }),
            info: {
                what: 'Accumulated snow and precipitation for this area from the University of Utah snow ensemble. It combines the GEFS (US) and ECMWF EPS (European) ensembles and applies statistical downscaling to bring them to the mountain.',
                how: `${ENSEMBLE_HOW} The bottom-left panel shows the 0.5&deg;C wet-bulb temperature level, which roughly tracks the rain/snow line.`,
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
        utah_ens_p: {
            cat: 'precip',
            needs: 'utah',
            label: 'Utah 10-day ensemble',
            title: a => `${a.label}: Utah ensemble precipitation, 10 days`,
            build: a => ({
                runs: utahRuns(12), runExact: true,
                urlFor: r => `https://weather.utah.edu/${ymd(r)}/images/models/ensgefsds/ENSGEFSDSPL_${a.utah}${ymdh(r)}F240.png`,
                fallbackUrl: UTAH,
            }),
            info: {
                what: 'The same point plot as in Snow Products: accumulated precipitation (and snow) for this area from the University of Utah snow ensemble. It combines the GEFS (US) and ECMWF EPS (European) ensembles and applies statistical downscaling to bring them to the mountain.',
                how: `${ENSEMBLE_HOW} The bottom-left panel shows the 0.5&deg;C wet-bulb temperature level, which roughly tracks the rain/snow line.`,
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
        rrfs: {
            cat: 'snow',
            needs: 'utah',
            label: 'RRFS 2.5-day ensemble',
            title: a => `${a.label}: RRFS snow ensemble, 2.5 days`,
            build: a => ({
                runs: utahRuns(12), runExact: true,
                urlFor: r => `https://weather.utah.edu/${ymd(r)}/images/models/rrfsqsf/RRFSPL_${a.utah}${ymdh(r)}F060.png`,
                fallbackUrl: UTAH,
            }),
            info: {
                what: 'Accumulated snow and precipitation for this area from the Rapid Refresh Forecast System (RRFS) ensemble, NOAA&rsquo;s next-generation convection-allowing ensemble. It runs out 60 hours at 3 km grid spacing, rerun every 6 hours. Plots are hosted by the University of Utah.',
                how: `${ENSEMBLE_HOW} The bottom-left panel shows the 0.5&deg;C wet-bulb temperature level, which roughly tracks the rain/snow line.`,
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
        hrrr: famProduct('hrrr', 'S', 'HRRR snow'),
        rrfs_map: famProduct('rrfs', 'S', 'RRFS snow'),
        utah_map: famProduct('ens', 'S', 'Utah snow ensemble'),
        hrrr_p: famProduct('hrrr', 'P', 'HRRR precipitation'),
        rrfs_p: famProduct('rrfs', 'P', 'RRFS precipitation'),
        utah_p: famProduct('ens', 'P', 'Utah precipitation ensemble'),
        uw_snow: {
            cat: 'snow',
            region: true, label: 'UW WRF snow',
            models: { acc: 'Accumulated, 1.33 km (48 h)', p3: '3-hour, 1.33 km (48 h)', acc4: 'Accumulated, 4 km (120 h)', p34: '3-hour, 4 km (120 h)', ens: '24-hour (ensemble mean)' },
            title: (a, st) => ({ acc: 'UW WRF accumulated snowfall (1.33 km)', p3: 'UW WRF 3-hour snowfall (1.33 km)', acc4: 'UW WRF accumulated snowfall (4 km)', p34: 'UW WRF 3-hour snowfall (4 km)', ens: 'UW WRF ensemble mean 24-hour snowfall' })[st.model] || 'UW WRF accumulated snowfall (1.33 km)',
            build: (a, st) => ({ acc: uwDet('snowacc', HOURLY48, 3), p3: uwDet('snow3', range(6, 48, 3), 6), acc4: uwDet('snowacc', range(1, 120, 1), 3, 'd3'), p34: uwDet('snow3', range(6, 120, 3), 6, 'd3'), ens: uwEns('msnow24', HOURLY_ENS, 24) })[st.model] || uwDet('snowacc', HOURLY48, 3),
            info: Object.assign({
                what: 'Snowfall from the University of Washington WRF model over Washington. The deterministic WRF shows either the snow total accumulated through each forecast hour or the snow that falls in each 3-hour period, on two grids: the 1.33 km nest (sharper terrain, shown out to 48 hours) and the 4 km domain, which runs the full 120 hours (5 days). The ensemble option is the mean of the UW WRF ensemble&rsquo;s 24-hour snowfall.',
                how: 'Use the accumulated map for totals and the 3-hour map to see when the heaviest bursts hit. Use the 1.33 km maps for the first two days and the 4 km maps to look further out; the coarser grid smooths the terrain, so expect less detail in the mountains. Compare the WRF with the ensemble mean: if a single run shows much more snow than the mean, treat it as the high end. ' + ENS_NOTE,
            }, UW_SRC),
        },
        uw_precip: {
            region: true, label: 'UW WRF total precip',
            models: { tot: 'Accumulated, 1.33 km (24-48 h)', p3: '3-hour, 1.33 km (48 h)', tot4: 'Accumulated, 4 km (24-120 h)', p34: '3-hour, 4 km (120 h)' },
            title: (a, st) => ({ p3: 'UW WRF 3-hour precipitation (1.33 km)', tot4: 'UW WRF total accumulated precipitation (4 km)', p34: 'UW WRF 3-hour precipitation (4 km)' })[st.model] || 'UW WRF total accumulated precipitation (1.33 km)',
            build: (a, st) => ({ p3: uwDet('pcp3', range(6, 48, 3), 6), tot4: uwDet('pcpt', range(24, 120, 12), 24, 'd3'), p34: uwDet('pcp3', range(6, 120, 3), 6, 'd3') })[st.model] || uwDet('pcpt', [24, 36, 48], 24),
            info: Object.assign({
                what: 'Precipitation (rain plus the water in snow) from the UW WRF model over Washington: either the total accumulated since the start of the run, which the model posts every 12 hours from 24 hours on, or the amount that falls in each 3-hour period. The 1.33 km nest is shown out to 48 hours; the 4 km domain runs the full 120 hours (5 days).',
                how: 'Compare it with the snow map: where precipitation is high but snow is low, the model has rain or a high snow level. Use the 3-hour maps for timing, and the 4 km maps to see storms beyond the first two days. Totals are heavily shaped by terrain, so look at the Cascade crest and windward slopes.',
            }, UW_SRC),
        },
        cw3e_snow: {
            cat: 'snow',
            region: true, compare: true, label: 'West-WRF 3 km snow (CW3E)',
            models: { GFS: 'GFS-driven', ECMWF: 'ECMWF-driven' },
            accums: { 6: '6 hours', 24: '24 hours', 48: '48 hours', 72: '72 hours' },
            title: (a, st) => `West-WRF 3 km snowfall, ${st.accum || 24}-hour accumulation (${st.model === 'ECMWF' ? 'ECMWF' : 'GFS'}-driven)`,
            build: (a, st) => cw3eSnow(st.model === 'ECMWF' ? 'ECMWF' : 'GFS', +st.accum || 24),
            info: {
                what: 'Maps of forecast snowfall for the whole West Coast from West-WRF, the regional model run by the Center for Western Weather and Water Extremes (CW3E) at UC San Diego at 3 km grid spacing. It is run twice a day, once driven by the GFS (American) and once by the ECMWF (European) global model, out to 5 days. You can show the snow that falls in each 6 hours, or the total over the last 24, 48 or 72 hours, ending at the forecast hour you pick. Runs from October to March.',
                how: 'The two drivers give two views of the same storm: where the GFS-driven and ECMWF-driven maps agree on the snow axis and the totals, confidence is higher, and where they differ the uncertainty is real. Compare 24, 48 and 72-hour totals to see how much of a storm total comes in the first day. The model needs a few hours after its run time to post, so the newest run may not be there yet; this page falls back to the previous run automatically.',
                source: 'CW3E West-WRF forecasts', sourceUrl: 'https://cw3e.ucsd.edu/',
            },
        },
        cw3e_qpf: {
            cat: 'precip', region: true, compare: true, label: 'West-WRF 3 km precip (CW3E)',
            models: { GFS: 'GFS-driven', ECMWF: 'ECMWF-driven' },
            accums: { 6: '6 hours', 72: '72 hours' },
            title: (a, st) => `West-WRF 3 km precipitation, ${st.accum || 6}-hour accumulation (${st.model === 'ECMWF' ? 'ECMWF' : 'GFS'}-driven)`,
            build: (a, st) => cw3eMap('qpf', st.model === 'ECMWF' ? 'ECMWF' : 'GFS', +st.accum || 6),
            info: {
                what: 'Maps of forecast precipitation (rain plus the water in snow) for the whole West Coast from West-WRF, the regional model run by the Center for Western Weather and Water Extremes (CW3E) at UC San Diego at 3 km grid spacing. It is run twice a day, once driven by the GFS (American) and once by the ECMWF (European) global model, out to 5 days. Choose the 6-hour amount for timing or the 72-hour total for the whole storm.',
                how: 'Where the GFS-driven and ECMWF-driven maps agree on where the heaviest precipitation falls, confidence is higher. Compare it with the snow map: where precipitation is heavy but snow is light, the model has rain or a high snow level. The 72-hour total is only available from forecast hour 72 on.',
                source: 'CW3E West-WRF forecasts', sourceUrl: 'https://cw3e.ucsd.edu/',
            },
        },
        uw_cloud: {
            cat: 'cloud',
            region: true, label: 'UW WRF clouds',
            models: { low: '0-3,000 ft', mid: '3,000-10,000 ft', high: '10,000-20,000 ft' },
            title: (a, st) => 'UW WRF ensemble mean cloud water, ' + ({ low: '0-3,000 ft', mid: '3,000-10,000 ft', high: '10,000-20,000 ft' })[st.model || 'low'],
            build: (a, st) => {
                const hrs = HOURLY_ENS.concat([0]).sort((x, y) => x - y);
                return ({ low: uwEns('qclst', hrs, 0), mid: uwEns('qcll', hrs, 0), high: uwEns('qclm', hrs, 0) })[st.model] || uwEns('qclst', hrs, 0);
            },
            info: Object.assign({
                what: 'Ensemble mean cloud water in three layers: the lowest 3,000 ft (valley fog and low stratus), 3,000 to 10,000 ft (the layer covering ski terrain), and 10,000 to 20,000 ft (higher cloud).',
                how: 'Use the middle layer to see whether the terrain will be in cloud, the low layer to judge valley fog and inversions, and the high layer to judge sunshine and sky color. ' + ENS_NOTE,
            }, UW_SRC),
        },
        plume_snow: {
            cat: 'snow',
            label: 'Model plume (snow)',
            title: a => `${a.label}: snowfall plume, NBM, HRRR, RRFS and HRDPS`,
            build: (a, st) => ({
                hours: [null], runs: plumeData ? [new Date(Date.parse(plumeData.cycles.nbm))] : null, runExact: true,
                urlFor: () => plumeChart(st.area, 'snow'),
                fallbackUrl: 'https://www.weather.gov/mdl/nbm_home',
            }),
            info: plumeInfo('snowfall'),
        },
        plume_precip: {
            cat: 'precip',
            label: 'Model plume (precip)',
            title: a => `${a.label}: liquid precipitation plume, NBM, HRRR, RRFS and HRDPS`,
            build: (a, st) => ({
                hours: [null], runs: plumeData ? [new Date(Date.parse(plumeData.cycles.nbm))] : null, runExact: true,
                urlFor: () => plumeChart(st.area, 'precip'),
                fallbackUrl: 'https://www.weather.gov/mdl/nbm_home',
            }),
            info: plumeInfo('liquid precipitation'),
        },
        wn3_snow: wn3Product('snowfall', 'snow', { snow: '24-hour', snow_total: 'Running total' }),
        wn3_precip: wn3Product('precipitation', 'precip', { precip: '24-hour', precip_total: 'Running total' }),
        nbm_cloud: {
            cat: 'cloud',
            label: 'NBM clouds',
            title: a => `${a.label}: NBM cloud cover`,
            build: (a, st) => ({
                hours: [null], runs: nbmData ? [new Date(Date.parse(nbmData.cycle_utc))] : null, runExact: true,
                urlFor: () => cloudChart(st.area) || '',
                fallbackUrl: 'https://www.weather.gov/mdl/nbm_home',
            }),
            info: {
                what: 'Total cloud cover from the National Blend of Models (NBM) for the grid cell nearest this area, every 3 hours, as a percent of the sky covered. It is the NBM deterministic value, with no spread shown.',
                how: 'Use it for sun versus cloud timing on touring and powder days: under about 25% is mostly sunny, over about 75% is mostly cloudy. Cloud cover is hard to forecast, so treat the exact hours as approximate and compare with the UW WRF cloud layers on the synoptic page.',
                source: 'NOAA National Blend of Models, via Herbie', sourceUrl: 'https://www.weather.gov/mdl/nbm_home',
            },
        },
        frz: {
            page: 'level',
            needs: 'basins', compare: true,
            label: 'CW3E watershed freezing levels',
            models: { ecmwf: 'ECMWF (European)', gefs: 'GEFS (American)' },
            title: (a, st) => `${(a.basins.find(b => b.id === st.basin) || a.basins[0]).label} freezing level: ${st.model === 'gefs' ? 'GEFS' : 'ECMWF'} ensemble`,
            build: (a, st) => {
                const b = a.basins.find(x => x.id === st.basin) || a.basins[0];
                return cw3eWatershed(st.model === 'gefs' ? 'GEFS_50' : 'ECMWF_ENS', b.id);
            },
            info: st => ({
                what: `The ${st.model === 'gefs' ? 'GEFS (American)' : 'ECMWF (European)'} ensemble forecast of the freezing level over this watershed. Each light gray line is one ensemble member. The bars show 6-hour precipitation averaged over the watershed, colored by the share of the watershed that gets snow versus rain in that period.`,
                how: 'Tightly spaced lines mean the models agree; widely spaced lines mean more uncertainty. Look at the ensemble mean (light green line) and the &plusmn;1 standard deviation spread (gray shading between the red and blue lines). Where the freezing level sits relative to the pass and base elevations tells you where it rains and where it snows. Choose Side by side to put the two models, or the two watersheds of an area on the crest, next to each other.',
                source: 'CW3E watershed freezing level forecasts', sourceUrl: 'https://cw3e.ucsd.edu/tools/forecasts/freezing-level-plume-diagrams/',
            }),
        },
        uw_snd: {
            page: 'level',
            needs: 'uw',
            label: 'UW WRF sounding',
            title: a => `${a.label}: UW WRF forecast sounding (${soundings[a.uw].name.replace(/,(WA|OR)$/, '')}, ${Math.round(soundings[a.uw].elevation_ft).toLocaleString('en-US')} ft)`,
            build: a => {
                const site = soundings[a.uw];
                return {
                    hours: site.frames.map(f => f.hour), runs: [CMWSounding.initDate(site)], runExact: true, maxWidth: 640,
                    urlFor: (r, h) => CMWSounding.skewT(site, Math.max(0, site.frames.findIndex(f => f.hour === h))),
                    fallbackUrl: 'https://a.atmos.washington.edu/mm5rt/rt/',
                };
            },
            info: a => ({
                what: `A forecast sounding from the University of Washington WRF model at ${soundings[a.uw].name.replace(/,(WA|OR)$/, '')}, the nearest UW sounding point to this area${a.uw === 'heheb' ? ' (about 27 miles south-southeast of Timberline, on the dry east side of Mt. Hood and roughly 3,000 ft lower, so read it as an analog for the freezing level and snow level, not a point forecast for the ski area; it comes from the 12 km UW WRF grid, since Oregon is outside the 4/3 km one)' : ''}: temperature (red) and dew point (green) up through the atmosphere, drawn on a skew-T. The blue line is 0&deg;C and the purple band is the dendritic growth zone, the layer between -12 and -18&deg;C where the best powder-making snow crystals grow. Dashed lines mark the freezing level and the snow level, the height where the wet-bulb temperature reaches 0&deg;C. When the surface is already below freezing, the level is below the ground and the label says so.`,
                how: 'Press play to watch the column evolve every 3 hours. Where the red and green lines touch the air is saturated (cloud or precipitation). Snow reaches the ground when the temperature below the cloud stays near or under freezing; a snow level well above the sounding point means rain there. A saturated layer (red and green lines together) inside the purple band supports the formation of fluffy dendrites. Treat one model run as a single scenario, and check it against the NBM, HRRR and ensembles.',
                source: 'University of Washington Atmospheric Sciences, PacNW WRF-GFS 4/3 km', sourceUrl: 'https://a.atmos.washington.edu/mm5rt/rt/',
            }),
        },
        uw_lvl: {
            page: 'level',
            needs: 'uw',
            label: 'UW WRF levels over time',
            title: a => `${a.label}: UW WRF freezing level and snow level (${soundings[a.uw].name.replace(/,(WA|OR)$/, '')})`,
            build: a => {
                const site = soundings[a.uw];
                return {
                    hours: [null], runs: [CMWSounding.initDate(site)], runExact: true,
                    urlFor: () => CMWSounding.levels(site),
                    fallbackUrl: 'https://a.atmos.washington.edu/mm5rt/rt/',
                };
            },
            info: a => ({
                what: 'The freezing level (blue) and the snow level (orange; the height where the wet-bulb temperature reaches 0&deg;C) from the UW WRF forecast soundings at the nearest UW sounding point' + (a.uw === 'heheb' ? ' (Hehe Butte, about 27 miles south-southeast of Timberline, on the dry east side of Mt. Hood and roughly 3,000 ft lower, so treat it as an analog for the levels, not a point forecast for the ski area)' : '') + ', every 3 hours for 72 hours. The dendritic growth zone over time is on the <a href="/dendritic-growth-zone.html">What&rsquo;s the DGZ</a> page.',
                how: 'Compare the snow level with the elevation you plan to ski (the dashed line is the sounding point itself). A snow level that drops below your elevation is the change from rain to snow. Hollow dots are levels below the sounding point&rsquo;s ground, extended downward at 6.5&deg;C per km. One model run is one scenario.',
                source: 'University of Washington Atmospheric Sciences, PacNW WRF-GFS 4/3 km', sourceUrl: 'https://a.atmos.washington.edu/mm5rt/rt/',
            }),
        },
        wn3_temp: Object.assign(wn3Product('2 m temperature', 'level', { temp: '2 m temperature' }), {
            page: 'level',
            label: 'WeatherNext 3 2 m temperature',
            info: st => ({
                what: 'The air temperature 2 m (about 6 ft) above the ground from every member of Google&rsquo;s WeatherNext 3 AI ensemble for this area, drawn by <a href="https://aiweatherguy.com" target="_blank" rel="noopener noreferrer">aiweatherguy.com</a>. In the colored grid each row is one member and time runs left to right; the boxes below show the spread of the members.',
                how: 'Watch when the temperature crosses freezing, and how far apart the members are when it does: a wide spread means the timing of a warm-up or cool-down is uncertain. This is the temperature at the forecast point, so compare it with the freezing level for higher or lower terrain. On a phone, swipe the chart sideways, or open the full chart from the source link below.',
                source: 'aiweatherguy.com meteograms (Google WeatherNext 3)', sourceUrl: wn3Page(AREAS[st.area].wn3, 'temp'),
            }),
        }),
        cw3e_fzl: {
            page: 'level', region: true, compare: true, label: 'West-WRF freezing level (CW3E)',
            models: { ECMWF: 'ECMWF-driven', GFS: 'GFS-driven' },
            subLabel: 'Grid',
            subs: { '3km': 'US West Coast, 3 km (5 days)', '9km': 'Northeast Pacific, 9 km (10 days)' },
            title: (a, st) => `West-WRF ${st.sub === '9km' ? '9 km' : '3 km'} freezing level, sea level pressure and 10 m wind (${st.model === 'GFS' ? 'GFS' : 'ECMWF'}-driven)`,
            build: (a, st, model) => cw3eFzl(model || (st.model === 'GFS' ? 'GFS' : 'ECMWF'), st.sub),
            info: {
                what: 'Maps of the forecast freezing level, sea level pressure and 10 m wind from West-WRF, the regional model run by the Center for Western Weather and Water Extremes (CW3E) at UC San Diego. The 3 km grid covers the US West Coast out 5 days; the 9 km grid covers the Northeast Pacific out 10 days, so you can see the storms before they arrive. It is run twice a day, driven either by the ECMWF or by the GFS.',
                how: 'Step through time and watch the freezing level over the Cascades: when it falls below pass level the precipitation turns to snow. Compare the ECMWF-driven and GFS-driven runs; where they agree on the timing of the drop, confidence is higher. Try Side by side to play both at once.',
                source: 'CW3E West-WRF forecasts', sourceUrl: 'https://cw3e.ucsd.edu/',
            },
        },
        uw_fzl: {
            page: 'level', region: true, compare: true, label: 'UW WRF freezing level (4 km)',
            title: () => 'UW WRF 4 km freezing level over Washington',
            // /wrfrt/data/{YYYYMMDDHH}/images_d3/fzlc.{FF}.0000.gif (no wa_ prefix), runs at 00Z and 12Z, hourly to 120 h; every third hour is shown
            build: () => ({
                hours: range(0, 120, 3), probeHour: 0, runs: uwRuns(4), runExact: true,
                urlFor: (r, h) => `${UW}/wrfrt/data/${ymdh(r)}/images_d3/fzlc.${pad(h, 2)}.0000.gif`,
                fallbackUrl: UW + '/wrfrt/',
            }),
            info: {
                what: 'The forecast freezing level, the height where the air temperature is 32&deg;F, across Washington from the University of Washington WRF model at 4 km grid spacing, out to 5 days.',
                how: 'Step through time and compare the freezing level with the elevation of the pass or ski area you care about: where it sits well above you, precipitation falls as rain, and where it drops below you, it turns to snow. The snow level is usually lower than the freezing level, so see the snow level tools above. Try Side by side with the West-WRF freezing level.',
                source: 'University of Washington Atmospheric Sciences WRF', sourceUrl: UW + '/wrfrt/',
            },
        },
        hrrr_ptype: {
            cat: 'precip', region: true, label: 'HRRR precipitation type',
            title: () => 'HRRR precipitation type',
            build: () => utahMap('hrrrqsf', 'HRRRPTYPE', range(1, 48, 1)),
            info: {
                what: 'The precipitation type the HRRR forecasts at each hour (rain, snow, freezing rain, sleet) over the Northwest, hosted by the University of Utah.',
                how: 'Use it with the snow and precipitation maps: it shows where the model has snow and where it has rain at a given hour, which is the quickest way to see the rain-snow line move. It is the model&rsquo;s own call at the surface, so mountain valleys and ridges can differ from what falls on the slopes.',
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
        utah_wbz: {
            page: 'level', region: true, compare: true, label: 'Wet-bulb 0.5°C height (Utah)',
            models: { hrrr: 'HRRR (48 h)', rrfs: 'RRFS (60 h)', ens: 'Utah ensemble (10 days)' },
            subLabel: 'Map', subs: utahSubs('hrrr'), panels: st => utahHas(st, 'hrrr'),
            title: (a, st) => `${utahName(st, 'hrrr')}: height of the 0.5°C wet-bulb level above ground`,
            build: (a, st, model) => { const f = UTAH_FAM[model || st.model] || UTAH_FAM.hrrr; return utahPanel(f, f.pre + 'WBZ', st); },
            info: {
                what: 'The height above the ground of the 0.5&deg;C wet-bulb temperature, which roughly tracks the rain-snow line, from the University of Utah&rsquo;s HRRR, RRFS and snow-ensemble maps. Low values mean the snow level is close to the ground; high values mean rain reaches high up the slopes.',
                how: 'Compare the height with the elevation of the pass or ski area above its valley: a height under a few hundred feet means snow right down to the ground, while thousands of feet means rain. For the RRFS and the Utah ensemble you can choose the mean, the control run, the minimum or the maximum. Try Side by side to compare two of them, or two models, on the timing of the drop.',
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
        utah_slr: {
            page: 'level', region: true, compare: true, label: 'Snow-liquid ratio (Utah)',
            models: { ens: 'Utah ensemble (10 days)', hrrr: 'HRRR (48 h)', rrfs: 'RRFS (60 h)' },
            subLabel: 'Map', subs: utahSubs('ens'), panels: st => utahHas(st, 'ens'),
            title: (a, st) => `${utahName(st, 'ens')}: snow-to-liquid ratio`,
            build: (a, st, model) => { const f = UTAH_FAM[model || st.model] || UTAH_FAM.ens; return utahPanel(f, f.pre + 'SR', st); },
            info: {
                what: 'Forecast snow-to-liquid ratio, the inches of snow that one inch of water makes, from the University of Utah snow ensemble, the HRRR or the RRFS. For the RRFS and the Utah ensemble you can choose the ensemble mean, the control run, or the minimum or maximum of the members. The colors are drawn only where snow is falling.',
                how: 'About 10 is typical. Lower numbers (under 8) mean wet, dense snow near freezing; higher numbers (15 or more) mean cold, dry, fluffy snow. Multiply the precipitation by the ratio to estimate snowfall, and put the minimum and maximum side by side to see how uncertain the ratio is. It pairs with the freezing level and the dendritic growth zone above.',
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH,
            },
        },
    };

    // Products are split into "Precipitation Products", "Snow Products" and "Cloud Cover Products" (a Type chip before Product).
    // Two map products of the same Type (snow or precipitation) can be played side by side: the viewer keeps the forecast times both have.
    // The freezing-level page has only one kind, so its Type chip is hidden.
    const CATS = [{ value: 'precip', label: 'Precipitation Products' }, { value: 'snow', label: 'Snow Products' }, { value: 'cloud', label: 'Cloud Cover Products' }, { value: 'level', label: 'Levels' }];
    const catOf = p => p.cat || (pageOf(p) === 'level' ? 'level' : 'precip');
    const productsFor = area => Object.keys(PRODUCTS).filter(k => pageOf(PRODUCTS[k]) === PAGE && !!PRODUCTS[k].region === !!AREAS[area].region && (!PRODUCTS[k].needs || AREAS[area][PRODUCTS[k].needs]) && (!/^nbm/.test(k) || (nbmData && NBM_SITE[area] && nbmData.sites[NBM_SITE[area]] && (k !== 'nbm_cloud' || nbmData.cloud_time_utc))) && (!/^plume/.test(k) || (plumeData && window.CMWPlume && NBM_SITE[area] && plumeData.sites[NBM_SITE[area]])));
    // Links made before the split (#product=uw_cloud or nbm_cloud) pick their type.
    (() => {
        const h = new URLSearchParams(location.hash.slice(1));
        if (h.get('product') && PRODUCTS[h.get('product')] && h.get('cat') !== catOf(PRODUCTS[h.get('product')])) { h.set('cat', catOf(PRODUCTS[h.get('product')])); history.replaceState(null, '', '#' + h.toString()); }
    })();

    // Other map products of the same Type that this one can be compared with (snow with snow, precipitation with precipitation)
    const partnersOf = st => (['snow', 'precip'].includes(catOf(PRODUCTS[st.product])) && PRODUCTS[st.product].region)
        ? productsFor(st.area).filter(k => k !== st.product && PRODUCTS[k].region && catOf(PRODUCTS[k]) === catOf(PRODUCTS[st.product])) : [];
    const hasPanels = (p, st) => (typeof p.panels === 'function' ? p.panels(st) : !!p.panels);
    const subsOf = (p, st) => (typeof p.subs === 'function' ? p.subs(st) : p.subs);
    const canCompare = st => !!PRODUCTS[st.product].compare || hasPanels(PRODUCTS[st.product], st) || partnersOf(st).length > 0;
    const firstKey = o => (o ? Object.keys(o)[0] : undefined);
    // the same accumulation in the other product where it has one (6-hour is 'h6' for the Utah-hosted maps and '6' for West-WRF)
    const matchAccum = (q, want) => {
        const norm = k => String(k).replace(/^h/, '');
        return Object.keys(q.accums).find(k => norm(k) === norm(want)) || firstKey(q.accums);
    };
    const panelText = (q, st) => (hasPanels(q, st) ? ', ' + PANELS[panelOf(st)].toLowerCase() : '');
    const accumText = (q, ac) => (q.accums && q.accums[ac] ? ` (${q.accums[ac]})` : '');

    const mount = () => {
        CMWViewer.mount(document.getElementById('viewer'), {
            singleMaxWidth: 760,
            selectors: [
                { key: 'area', label: 'Area', select: true, alwaysShow: true, options: Object.keys(AREAS).map(k => ({ value: k, label: AREAS[k].label })) },
                { key: 'cat', label: 'Type', options: st => CATS.filter(c => productsFor(st.area).some(k => catOf(PRODUCTS[k]) === c.value)) },
                { key: 'product', label: 'Product', list: true, within: 'cat', options: st => productsFor(st.area).filter(k => catOf(PRODUCTS[k]) === st.cat).map(k => ({ value: k, label: PRODUCTS[k].label })) },
                { key: 'basin', label: 'Watershed', top: true, options: st => st.product === 'frz' && AREAS[st.area].basins ? AREAS[st.area].basins.map(b => ({ value: b.id, label: b.label })) : [{ value: '-', label: '-' }] },
                { key: 'model', label: 'Model', top: true, options: st => PRODUCTS[st.product].models ? Object.keys(PRODUCTS[st.product].models).map(m => ({ value: m, label: PRODUCTS[st.product].models[m] })) : [{ value: '-', label: '-' }] },
                { key: 'sub', label: st => PRODUCTS[st.product].subLabel || '', top: true, options: st => { const subs = subsOf(PRODUCTS[st.product], st); return subs ? Object.keys(subs).map(m => ({ value: m, label: subs[m] })) : [{ value: '-', label: '-' }]; } },
                { key: 'accum', label: 'Accumulation', options: st => PRODUCTS[st.product].accums ? Object.keys(PRODUCTS[st.product].accums).map(m => ({ value: m, label: PRODUCTS[st.product].accums[m] })) : [{ value: '-', label: '-' }] },
                { key: 'layout', label: 'Layout', options: st => canCompare(st) ? [{ value: 'single', label: 'One map' }, { value: 'compare', label: 'Side by side' }] : [{ value: 'single', label: '-' }] },
                { key: 'vs', label: 'Compare with', options: st => {
                    const p = PRODUCTS[st.product];
                    if (st.layout !== 'compare') return [{ value: '-', label: '-' }];
                    const own = p.compare ? Object.keys(p.models).filter(m => m !== st.model).map(m => ({ value: m, label: p.models[m] })) : [];
                    const other = partnersOf(st).map(k => ({ value: 'p:' + k, label: PRODUCTS[k].label }));
                    if (hasPanels(p, st)) own.unshift(...Object.keys(PANELS).filter(m => m !== panelOf(st)).map(m => ({ value: 'panel:' + m, label: PANELS[m] })));   // the other panels of the same figure
                    if (st.product === 'frz') own.push(...AREAS[st.area].basins.filter(b => b.id !== st.basin).map(b => ({ value: 'basin:' + b.id, label: b.label })));   // the same model over the area's other watershed
                    return own.concat(other).length ? own.concat(other) : [{ value: '-', label: '-' }];
                } },
            ],
            resolve(st) {
                const a = AREAS[st.area], p = PRODUCTS[st.product];
                const info = typeof p.info === 'function' ? p.info(st.product === 'uw_snd' || st.product === 'uw_lvl' ? a : st) : p.info;
                const view = Object.assign({ hours: [null], runs: null, runExact: false, title: p.title(a, st), info,
                    latestNote: 'Always the most recent run. The run and valid times are printed on the figure, in Z (UTC).' }, p.build(a, st));
                if (st.layout === 'compare' && st.vs && st.vs !== '-') {
                    if (vsPanel(st) && hasPanels(p, st)) {
                        view.compare = [panelOf(st), vsPanel(st)].map(m => ({ label: PANELS[m], view: p.build(a, Object.assign({}, st, { sub: m }), st.model) }));
                    } else if (/^basin:/.test(st.vs) && p.compare) {
                        const ids = [st.basin, st.vs.slice(6)], name = id => (a.basins.find(b => b.id === id) || a.basins[0]).label;
                        view.title = `${ids.map(name).join(' vs ')} freezing level: ${p.models[st.model]} ensemble`;
                        view.compare = ids.map(id => ({ label: name(id), view: p.build(a, Object.assign({}, st, { basin: id })) }));
                    } else if (/^p:/.test(st.vs) && PRODUCTS[st.vs.slice(2)]) {
                        // another product of the same Type: its first model and, where it has the same accumulation, the same accumulation
                        const qk = st.vs.slice(2), q = PRODUCTS[qk];
                        const st2 = Object.assign({}, st, { product: qk, model: firstKey(q.models), sub: hasPanels(p, st) && hasPanels(q, st) ? st.sub : firstKey(subsOf(q, st)),
                            accum: q.accums ? matchAccum(q, st.accum) : undefined });
                        const lab1 = (p.compare && p.models ? p.models[st.model] + ' ' : '') + p.label + panelText(p, st) + accumText(p, st.accum);
                        const lab2 = (q.compare && q.models ? q.models[st2.model] + ' ' : '') + q.label + panelText(q, st2) + accumText(q, st2.accum);
                        view.title = `${lab1} vs ${lab2}`;
                        view.compare = [{ label: lab1, view: p.build(a, st, st.model) }, { label: lab2, view: q.build(a, st2, st2.model) }];
                    } else if (p.compare && p.models[st.vs] && st.vs !== st.model) {
                        // one view per model; for the freezing-level maps the model key is also the build argument
                        const ids = [st.model, st.vs];
                        view.title = `${p.title(a, st).replace(/ \((?:GFS|ECMWF)-driven\)$|: (?:GEFS|ECMWF) ensemble$/, '')}: ${p.models[st.model]} vs ${p.models[st.vs]}`;
                        view.compare = ids.map(m => {
                            const s2 = Object.assign({}, st, { model: m });
                            return { label: p.models[m] + panelText(p, s2), view: p.build(a, s2, m) };
                        });
                    }
                }
                return view;
            },
        });
    };
    const getJson = name => fetch(BASE + 'data/' + name, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    // Links made before the split (#product=frz, uw_snd, uw_lvl on the precipitation page) go to the new page.
    if (PAGE === 'precip' && /[#&]product=(frz|uw_snd|uw_lvl)(&|$)/.test(location.hash)) {
        location.replace(BASE.replace(/assets\/$/, 'tools/model-tools-freezing-level.html') + location.hash);
        return;
    }
    const uwSites = [...new Set(Object.values(AREAS).map(a => a.uw).filter(Boolean))];
    Promise.all([getJson('nbm_plumes.json'), getJson('plume_live.json'), Promise.all(uwSites.map(k => CMWSounding.load(k)))])
        .then(([nbm, plume, uw]) => {
            nbmData = nbm; plumeData = plume;
            uwSites.forEach((k, i) => { if (uw[i] && uw[i].frames && uw[i].frames.length) soundings[k] = uw[i]; });
            Object.values(AREAS).forEach(a => { if (a.uw && !soundings[a.uw]) delete a.uw; });   // no data: hide the products for that area
            mount();
        });
}());
