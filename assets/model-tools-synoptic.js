// Synoptic tools page: product catalog for assets/model-viewer.js.
// Every image URL carries its model run (YYYYMMDDHH), so run times are exact. The viewer tries
// the newest candidate run first and falls back to earlier ones; frames a source does not have
// are skipped. To fix a broken link, edit the url builders below.
(function () {
    'use strict';
    const BASE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');
    const range = (start, end, step) => Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => start + i * step);
    const pad = (n, w) => String(n).padStart(w, '0');
    const ymd = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`;
    const ymdh = d => ymd(d) + pad(d.getUTCHours(), 2);

    // Newest-first candidate runs on a fixed cycle (every `cycleH` hours), starting from now.
    function runs(cycleH, n) {
        const step = cycleH * 3600e3;
        const base = Math.floor(Date.now() / step) * step;
        return Array.from({ length: n }, (_, i) => new Date(base - i * step));
    }

    const CW3E = 'https://cw3e-sites.ucsd.edu/images';
    const UTAH = 'https://weather.utah.edu';
    const CW3E_HOME = 'https://cw3e.ucsd.edu/';
    const SRC_CW3E = { source: 'CW3E, UC San Diego', sourceUrl: CW3E_HOME };

    // CW3E map products: /{prod}/v1/{model}/{region}/{run}/1/{prod}__v1__{model}__{region}__{run}__1__F###.png
    function cw3eMap(prod, model, region, cycleH, hours, probeHour) {
        return {
            hours, probeHour, runs: runs(cycleH, 8), runExact: true,
            urlFor: (r, h) => `${CW3E}/${prod}/v1/${model}/${region}/${ymdh(r)}/1/${prod}__v1__${model}__${region}__${ymdh(r)}__1__F${pad(h, 3)}.png`,
            fallbackUrl: CW3E_HOME,
        };
    }
    // CW3E West-WRF maps carry the cold season in the path: /{prod}/{season}/{model}/{region}/{run}/1/{prod}__{season}__{model}__{region}__{run}__1__F###.png
    const season = d => { const y = d.getUTCFullYear(), s = d.getUTCMonth() >= 6 ? y : y - 1; return `${s}-${s + 1}`; };
    function wwrfMap(prod, model, region, cycleH, hours, probeHour) {
        return {
            hours, probeHour, runs: runs(cycleH, 8), runExact: true,
            urlFor: (r, h) => `${CW3E}/${prod}/${season(r)}/${model}/${region}/${ymdh(r)}/1/${prod}__${season(r)}__${model}__${region}__${ymdh(r)}__1__F${pad(h, 3)}.png`,
            fallbackUrl: CW3E_HOME,
        };
    }
    // AR landfall tool: one image per run covering the whole forecast (F384)
    function landfall(model, cycleH) {
        return {
            hours: [null], runs: runs(cycleH, 8), runExact: true,
            urlFor: r => `${CW3E}/landfalltool_ivt250_probability/v1/${model}/coast/${ymdh(r)}/1/landfalltool_ivt250_probability__v1__${model}__coast__${ymdh(r)}__1__F384.png`,
            fallbackUrl: CW3E_HOME,
        };
    }
    // Utah synoptic panels: /{YYYYMMDD}/images/models/{dir}/{prefix}{YYYYMMDDHH}F###.png
    function utah(dir, prefix, cycleH) {
        return {
            hours: range(0, 240, 6), runs: runs(cycleH, 8), runExact: true,
            urlFor: (r, h) => `${UTAH}/${ymd(r)}/images/models/${dir}/${prefix}${ymdh(r)}F${pad(h, 3)}.png`,
            fallbackUrl: UTAH + '/',
        };
    }

    // The Utah figure is four maps, each with its own color scale. We show one at a time (or all four), with the scale enlarged and always on
    // the right so two maps line up side by side. Pixels are measured on their 1875x1249 figure; if the size changes, the whole figure is shown.
    const UTAH_PANELS = { z500: '500 mb height and vorticity', slp: 'Sea level pressure and precipitation', t700: '700 mb temperature, humidity and wind', ivt: 'Water vapor transport (IVT)', all: 'All four' };
    const PANEL_SHORT = { z500: '500 mb', slp: 'SLP + precip', t700: '700 mb', ivt: 'IVT', all: 'All four' };   // on the buttons above the map
    const UTAH_BAR = { z500: [22, 64, 436], slp: [1798, 102, 400], t700: [22, 744, 356], ivt: [1798, 690, 410] };   // x, y, height of the scale and its label
    function utahCrop(which) {
        const right = which === 'slp' || which === 'ivt', low = which === 't700' || which === 'ivt';
        const x = right ? 942 : 78, tx = right ? 1097 : 78, dy = low ? 598 : 0;   // titles on the right are right-aligned: moved left, clear of the zoom buttons
        const [bx, by, bh] = UTAH_BAR[which], k = 1.28;
        return {
            w: 930, h: 607,
            fits: im => im.naturalWidth === 1875 && im.naturalHeight === 1249,
            parts: [
                [tx, 22, 700, 21, 0, 0, 700, 21],                       // run time (left) or valid time (right), printed over the top maps only
                ...(which === 'ivt'
                    ? [[942, 641, 158, 19, 0, 21, 158, 19], [1480, 641, 317, 19, 383, 21, 317, 19]]   // the arrow key, then the title
                    : [[tx, 43 + dy, 700, 19, 0, 21, 700, 19]]),
                [x, low ? 659 : 63, 855, 567, 0, 40, 855, 567],         // the map
                [bx, by, 54, bh, 859, 40 + (567 - bh * k) / 2, 54 * k, bh * k],
            ],
        };
    }

    // UW WRF 4 km (d3) 850 hPa temperature: /wrfrt/data/{YYYYMMDDHH}/images_d3/wa_850t.##.0000.gif, hourly to 120 h, runs every 12 h
    const UW = 'https://a.atmos.washington.edu/wrfrt/data';
    function uwT850() {
        return {
            hours: range(0, 120, 3), probeHour: 3, runs: runs(12, 6), runExact: true,
            urlFor: (r, h) => `${UW}/${ymdh(r)}/images_d3/wa_850t.${pad(h, 2)}.0000.gif`,
            fallbackUrl: 'https://a.atmos.washington.edu/wrfrt/',
        };
    }

    // UW WRF 10 m wind maps (ww_ files over Washington): hourly, 120 h on the 4 km domain (d3), 72 h on the 1.33 km nest (d4), speeds in knots
    function uwWind(v, domain) {
        return {
            hours: domain === 'd4' ? range(1, 72, 1) : range(1, 120, 1), probeHour: 3, runs: runs(6, 8), runExact: true,
            urlFor: (r, h) => `${UW}/${ymdh(r)}/images_${domain}/ww_${v}.${pad(h, 2)}.0000.gif`,
            fallbackUrl: 'https://a.atmos.washington.edu/wrfrt/',
        };
    }
    const SRC_UW = { source: 'University of Washington Atmospheric Sciences WRF', sourceUrl: 'https://a.atmos.washington.edu/wrfrt/' };
    const uwWindProduct = (v, label, title, what, how) => ({
        label: 'UW WRF ' + label,
        models: ['uw4', 'uw133'],
        title: m => `${title} (${m === 'uw133' ? '1.33 km' : '4 km'})`,
        build: m => uwWind(v, m === 'uw133' ? 'd4' : 'd3'),
        info: Object.assign({ what, how }, SRC_UW),
    });

    // GFS maps from Alicia Bentley's real-time site (University at Albany): /images/northamer/{prod}/{prod}_{frame}.png. The file name carries a frame
    // number, not a run: frame 57 is the analysis (hour 0) of the newest run, each frame is 6 h, and frames run to 89 (hour 192). A run's maps appear about
    // 5 h after its run time (the 12Z set was last modified at about 16:35Z), so the run assumed here is the newest 6-hourly one at least ALB_DELAY_H old.
    const ALB = 'https://www.atmos.albany.edu/student/abentley/realtime/images/northamer';
    const ALB_HOME = 'https://www.atmos.albany.edu/student/abentley/realtime/';
    const ALB_DELAY_H = 5, ALB_ANALYSIS_FRAME = 57;
    const SRC_ALB = { source: 'Alicia M. Bentley, University at Albany real-time GFS maps', sourceUrl: ALB_HOME };
    function albView(prod) {
        const step = 6 * 3600e3, run = new Date(Math.floor((Date.now() - ALB_DELAY_H * 3600e3) / step) * step);
        return {
            hours: range(0, 192, 6), probeHour: 0, runs: [run], runExact: true,
            urlFor: (r, h) => `${ALB}/${prod}/${prod}_${ALB_ANALYSIS_FRAME + h / 6}.png?run=${ymdh(r)}`,
            fallbackUrl: ALB_HOME,
        };
    }
    const ALB_NOTE = ' The map file names do not carry the run time, so the times shown assume the newest GFS run; for a few hours after a new run, a map may still be from the previous one.';
    const albProduct = (prod, label, title, what, how) => ({
        label, models: ['gfs'], noCompare: true,
        title: () => title,
        build: () => albView(prod),
        info: Object.assign({ what: what + ALB_NOTE, how }, SRC_ALB),
    });

    // Point for the ensemble AR plume (off the Washington coast) and how far out it looks: F240 is the 10-day version
    const PLUME = { point: '47.0N_124.0W', hours: 240 };

    // North Pacific SST anomaly (scripts/sst_anomaly_maps.py): one map every few days plus the latest, listed in a manifest.
    // Frames are dates, not forecast hours, so hours are the day offsets from the first date (the run is noon UTC on that date).
    let sst = null;
    function sstView() {
        const ds = sst.dates.map(d => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), 12));
        return {
            hours: ds.map(t => (t - ds[0]) / 3600e3), runs: [new Date(ds[0])], runExact: true,
            urlFor: (r, h) => { const d = new Date(r.getTime() + h * 3600e3), p = (n, w) => String(n).padStart(w, '0');
                return `${BASE}data/sst/${sst.file.replace('{date}', `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1, 2)}${p(d.getUTCDate(), 2)}`)}`; },
            observed: 'Daily analysis (observations), not a forecast. The newest map is a day or two old. Frames are spaced a few days apart.',
            fallbackUrl: 'https://www.ncei.noaa.gov/products/optimum-interpolation-sst',
        };
    }

    // The product list is grouped by the main field each product shows, in this order; the chips carry the group names.
    const GROUPS = [
        ['Synoptic overview (University of Utah)', ['utah']],
        ['Upper level products', ['z500anom', 'vort500']],
        ['Mid and surface level products', ['temp850', 't850anom', 'mslp_jet', 'uw_wind', 'uw_gust', 'uw_gustmax', 'sst']],
        ['Moisture and atmospheric rivers', ['ivt', 'hgt700', 'arlt', 'plume']],
    ];
    // Groups shown as dropdowns (collapsed unless they hold the current product); the note follows the name in the summary line
    const DROPS = { 'Upper level products': '(height anomaly, vorticity)', 'Mid and surface level products': '(temps, winds, sfc. pres.)', 'Moisture and atmospheric rivers': '(IVT, precipitable water, AR outlooks)' };
    const groupOf = k => { const g = GROUPS.find(x => x[1].includes(k)); return g ? g[0] : 'Other'; };
    function organize() {
        const ordered = [];
        GROUPS.forEach(([, keys]) => keys.forEach(k => { if (PRODUCTS[k]) ordered.push(k); }));
        Object.keys(PRODUCTS).forEach(k => { if (!ordered.includes(k)) ordered.push(k); });
        const copy = Object.assign({}, PRODUCTS);
        Object.keys(PRODUCTS).forEach(k => delete PRODUCTS[k]);
        ordered.forEach(k => { PRODUCTS[k] = copy[k]; });
    }

    const MODELS = {
        oisst: 'NOAA OISST',
        uw4: 'UW WRF 4 km (120 h)', uw133: 'UW WRF 1.33 km (72 h)',
        gfs: 'GFS', ecmwf: 'ECMWF HRES', aifs: 'ECMWF AIFS (AI)', hres: 'ECMWF HRES',
        gefs: 'GEFS', eps: 'ECMWF ENS', diff: 'ECMWF ENS minus GEFS',
        wwrf_ecmwf: 'West-WRF (ECMWF-driven)', wwrf_gfs: 'West-WRF (GFS-driven)',
        wwrf_p500: 'West-WRF ensemble: IVT above 500', wwrf_p250: 'West-WRF ensemble: IVT above 250',
    };
    const modelName = m => MODELS[m];
    // Side by side pairs a model with a sibling from the same family first (West-WRF with West-WRF, the global models together)
    const family = m => (/^wwrf_p/.test(m) ? 'prob' : /^wwrf/.test(m) ? 'wwrf' : 'global');
    const partners = (list, m) => list.filter(x => x !== m).sort((a, b) => (family(b) === family(m)) - (family(a) === family(m)));

    const PRODUCTS = {
        ivt: {
            label: 'Moisture (IVT)',
            models: ['gfs', 'ecmwf', 'wwrf_gfs', 'wwrf_ecmwf', 'wwrf_p500', 'wwrf_p250'],
            title: m => /^wwrf_p/.test(m) ? `West-WRF ensemble: probability that IVT is above ${m === 'wwrf_p250' ? 250 : 500} kg/m/s` : /^wwrf/.test(m) ? `${modelName(m)} integrated vapor transport and sea level pressure (9 km)` : `${modelName(m)} Integrated Vapor Transport`,
            build: m => ({
                gfs: () => cw3eMap('ivt_map', 'GFS_25', 'NEPac', 6, range(12, 240, 6), 12),
                ecmwf: () => cw3eMap('ivt_map', 'ECMWF_HRes', 'NEPac', 12, range(12, 240, 6), 12),
                wwrf_gfs: () => wwrfMap('ivt_map', 'WWRF_9km_GFS', 'NEPac', 12, range(0, 240, 6), 0),
                wwrf_ecmwf: () => wwrfMap('ivt_map', 'WWRF_9km_ECMWF', 'NEPac', 12, range(0, 240, 3), 0),
                wwrf_p500: () => wwrfMap('ivt500_probability_map', 'WWRF_9km_ENS', 'NEPac', 24, range(0, 168, 6), 0),
                wwrf_p250: () => wwrfMap('ivt250_probability_map', 'WWRF_9km_ENS', 'NEPac', 24, range(0, 168, 6), 0),
            })[m](),
            info: m => /^wwrf_p/.test(m) ? Object.assign({
                what: `The chance, from the West-WRF ensemble, that integrated vapor transport (IVT) is above ${m === 'wwrf_p250' ? '250 kg/m/s, a common threshold for an atmospheric river' : '500 kg/m/s, which marks a strong atmospheric river'}. It is issued once a day from the 00Z run and reaches 7 days. Pick the 500 or the 250 threshold.`,
                how: 'High probabilities over or just upwind of Washington mean many ensemble members bring that much moisture there at that time. Low probabilities do not rule out moisture; they mean few members reach the threshold. The 500 map is the one to watch for heavy, flood-producing rain. Try Side by side to put it next to the model maps.',
            }, SRC_CW3E) : Object.assign({
                what: 'Integrated vapor transport (IVT) is the total water vapor being carried through the air column, in kg/m/s. It is the standard way to spot atmospheric rivers: long, narrow corridors of IVT aimed at the coast. Values above about 250 are indicative of atmospheric river conditions.'
                    + (/^wwrf/.test(m) ? ' The West-WRF maps come from the regional model run by CW3E at 9 km grid spacing, driven by the ' + (m === 'wwrf_gfs' ? 'GFS' : 'ECMWF') + ', and add sea level pressure.' : ''),
                how: 'Watch where the plume makes landfall as you step forward. A plume aimed at Washington, especially with high IVT (orange/red), likely means heavy mountain precipitation. Compare models: if they agree on timing and landfall latitude, confidence is higher. Try Side by side to play two at once.',
            }, SRC_CW3E),
        },
        temp850: {
            label: '850 mb temperature',
            models: ['uw4', 'gfs', 'ecmwf'],
            title: m => `${modelName(m)} 850 hPa Temperature`,
            build: m => m === 'uw4' ? uwT850()
                : m === 'gfs'
                    ? cw3eMap('850hpa_temperature_map', 'GFS_25', 'NEPac', 6, range(0, 240, 6), 0)
                    : cw3eMap('850hpa_temperature_map', 'ECMWF_HRes', 'NEPac', 12, range(0, 240, 3), 0),
            info: m => Object.assign({
                what: 'This map shows the temperature at 850 hPa (about 5,000 feet). Because most of our storms come from the ocean, this level provides a good indication of whether cold/warm air will move into the mountains.'
                    + (m === 'uw4' ? ' This one is the UW WRF at 4 km, out to 5 days, covering Washington.' : ''),
                how: 'A 0&deg;C line near or below the Cascade crest suggests snow levels may be around pass level. Compare models: a few degrees of disagreement here is the difference between rain and snow.',
            }, m === 'uw4' ? { source: 'University of Washington Atmospheric Sciences WRF', sourceUrl: 'https://a.atmos.washington.edu/wrfrt/' } : SRC_CW3E),
        },
        uw_wind: uwWindProduct('wssfc', 'wind speed', 'UW WRF wind speed',
            'Wind speed at 10 m (about 33 ft) above the ground, shaded in knots (1 knot = 1.15 mph), with wind barbs (a full barb is 10 knots) and sea level pressure contours, from the University of Washington WRF.',
            'Look for the tight pressure gradients (contours packed together) and where the shading goes above 25 to 30 knots: those are the windy corridors, usually the coast, the Strait of Juan de Fuca, the Cascade Crest and the passes.'),
        uw_gust: uwWindProduct('wgsfc', 'wind gusts', 'UW WRF wind gusts',
            'The forecast 10 m wind gust at each hour, shaded in knots (1 knot = 1.15 mph), with wind barbs and sea level pressure contours, from the University of Washington WRF over Washington.',
            'Higher gust potential indicates greater chance for snow transport, visibility issues, and wind holds at resorts. Above about 40 knots (46 mph) is damaging. This is the maximum estimated gust in one hour, not the strongest gust in a forecast period (see the maximum gust product).'),
        uw_gustmax: uwWindProduct('wgmax', 'maximum accumulated wind gust', 'UW WRF maximum accumulated wind gust',
            'The strongest 10 m wind gust the model produces at each point from the start of the run through the forecast hour you pick, shaded in knots (1 knot = 1.15 mph), from the University of Washington WRF.',
            'Accumulated maximum gusts are useful for seeing when and where the strongest gusts will be. If values no longer increase, the maximum gust at that point has passed.'),
        z500anom: albProduct('500g_anom', '500 mb height anomaly', 'GFS 500 mb height anomaly',
            'How far the GFS 500 mb height (about 18,000 ft) is from the long-term average for the date. Positive anomalies are ridges stronger than normal, negative anomalies are troughs deeper than normal. Read the color bar for the units.',
            'Look for the big anomaly centers, especially off the coast and over the Gulf of Alaska, and follow how they move. A strong negative anomaly heading for Washington means a deeper trough and usually cooler, stormier weather; a strong positive anomaly means a ridge and drier weather. The Gulf of Alaska pattern a week out is a good hint at the storm track.'),
        vort500: albProduct('rel_vort', '500 mb vorticity', 'GFS 500 mb relative vorticity',
            'The spin of the air at 500 mb (about 18,000 ft) in the GFS. Positive relative vorticity is counterclockwise (cyclonic) spin, found in troughs and small waves in the flow; negative is clockwise spin, found in ridges.',
            'Follow the local maxima of vorticity as they travel toward Washington: each one is a disturbance that can trigger a burst of precipitation. Compare with the 500 mb height maps to see whether a feature is a big trough or a small, fast shortwave.'),
        t850anom: albProduct('850t_anom', '850 mb temperature anomaly', 'GFS 850 mb temperature anomaly',
            'How much warmer or colder than the long-term average the GFS has the air at 850 mb (about 5,000 ft) for the date. Read the color bar for the units.',
            'Large cold anomalies over Washington point to cold storms, low snow levels and lighter snow; warm anomalies point to high snow levels and rain on the mountains. Compare with the 850 mb temperature maps for the actual temperatures, since a large anomaly can still be near freezing in the cold season.'),
        hgt700: albProduct('700wind_pw', '700 mb heights, winds, moisture', 'GFS 700 mb heights, winds and precipitable water',
            'The 700 mb height (about 10,000 ft) and wind, with the precipitable water (the total water vapor in the air column) shaded, from the GFS.',
            'Strong winds at 700 mb blowing across the Cascades with a lot of precipitable water mean moisture is being lifted up the mountains, the setup for heavy precipitation. Light winds or low precipitable water mean less. Watch for the moist plume arriving and the wind direction: westerly or southwesterly winds favor the west slopes.'),
        mslp_jet: albProduct('mslp_jet', 'Surface pressure, jet, thickness', 'GFS mean sea level pressure, 250 mb winds and 1000-500 mb thickness',
            'The GFS mean sea level pressure (lows and highs at the surface), the wind speed at 250 mb (the jet stream, about 34,000 ft), and the 1000 to 500 mb thickness, which is how deep the layer of air between those levels is.',
            'Thickness is a measure of the average temperature of the lower atmosphere: low thickness means cold air, high thickness means warm air. Surface lows tucked under the jet core are the strongest storms. Use it to see where the cold air and the storm centers are, and whether the jet is pointing at Washington.'),
        arlt: {
            noCompare: true,
            label: 'AR landfall probability',
            models: ['gefs', 'eps', 'diff'],
            title: m => m === 'diff' ? 'AR landfall probability: ECMWF ENS minus GEFS' : `${modelName(m)} AR landfall probability`,
            build: m => ({ gefs: landfall('GEFS_50', 6), eps: landfall('ECMWF_ENS', 12), diff: landfall('ECMWF_ENS-GEFS_50', 12) })[m],
            info: Object.assign({
                what: 'An ensemble forecast of atmospheric rivers reaching the West Coast: the probability that IVT exceeds 250 kg/m/s, by latitude along the coast and by time over the next 16 days. The third option shows how the European and American ensembles differ.',
                how: 'In our region, storms originate in the Pacific and travel from the west towards the coast. Treat this plot like you are looking at storms approaching the West Coast. Find the latitude band for Washington (about 46&ndash;49&deg;N) and read across from right to left (time axis). Look for whenever the probability rises. High probability means most ensemble members bring an atmospheric river there at that time. In the difference view, strong colors mean the two ensembles disagree.',
            }, SRC_CW3E),
        },
        plume: {
            label: 'AR outlook (ensemble)',
            models: ['gefs'],
            title: () => 'Ensemble AR outlook: GEFS and ECMWF IVT plumes, 10 days',
            build: () => ({
                hours: [null], runs: runs(12, 8), runExact: true,
                urlFor: r => `${CW3E}/ivt_ensembleplumes/v1/GEFS_50_ECMWF_ENS/${PLUME.point}/${ymdh(r)}/1/ivt_ensembleplumes__v1__GEFS_50_ECMWF_ENS__${PLUME.point}__${ymdh(r)}__1__F${PLUME.hours}.png`,
                fallbackUrl: CW3E_HOME,
            }),
            info: Object.assign({
                what: 'IVT plumes out to 10 days for a point on the coast off Washington (47.0N, 124.0W) from the GEFS and ECMWF ensembles together, so you can compare how strong and how well-timed an atmospheric river is across models.',
                how: 'Each line is an ensemble member. Look for when the plumes peak and how far apart the models are. Tight bunching means high confidence in timing and strength.',
            }, SRC_CW3E),
        },
        sst: {
            noCompare: true,
            label: 'North Pacific SST anomaly',
            models: ['oisst'],
            title: () => 'North Pacific sea surface temperature anomaly, Japan to the Washington coast',
            build: () => sstView(),
            info: {
                what: 'How much warmer or colder than the 1991&ndash;2020 average the surface of the North Pacific is, from NOAA&rsquo;s daily optimum interpolation SST analysis (OISST v2.1, 0.25&deg; grid). It covers the whole Northern Pacific from Japan to the Washington coast, with a map every few days over the past two months, ending with the latest day. Grey is land or missing data.',
                how: 'The ocean fuels the storms we get, so look at the anomalies in the Gulf of Alaska and Central North Pacific. Step through the maps to see whether the pattern is growing or fading. It changes slowly, so read it as background for the season, not the next storm.',
                source: 'NOAA NCEI OISST v2.1', sourceUrl: 'https://www.ncei.noaa.gov/products/optimum-interpolation-sst',
            },
        },
        utah: {
            label: 'Utah synoptic panels',
            models: ['gfs', 'hres', 'aifs'],
            panels: UTAH_PANELS,
            title: (m, panel) => (panel === 'all' ? `${modelName(m)} Synoptic Panels` : `${modelName(m)}: ${UTAH_PANELS[panel]}`),
            build: (m, panel) => Object.assign(({
                gfs: utah('gfs0p25', 'GFSSY_WS', 6),
                hres: utah('hres', 'HRESSY_WS', 12),
                aifs: utah('aifs', 'AIFSSY_WS', 6),
            })[m], panel && panel !== 'all' ? { crop: utahCrop(panel) } : {}),
            info: {
                what: 'A synoptic overview from the University of Utah in four maps: 500 mb heights and vorticity, sea level pressure and precipitation, 700 mb temperature and humidity, and IVT. Show one at a time or all four. Choose the American GFS, the European HRES, or the European AI model (AIFS).',
                how: 'Use it to see the large-scale pattern beyond the range of the other products on this page. Treat the longer range forecast with greater caution, and compare the AI model to the physics-based ones: agreement is a good sign. Side by side compares two models on the same map, or two maps from the same model.',
                source: 'University of Utah Atmospheric Sciences', sourceUrl: UTAH + '/',
            },
        },
    };

    // Product chips, plus a link out to AI Weather Guy's WeatherNext 3 maps at the end of the first (synoptic overview) group
    function productOptions() {
        const opts = Object.keys(PRODUCTS).map(k => ({ value: k, label: PRODUCTS[k].label, group: groupOf(k), drop: groupOf(k) in DROPS, groupNote: DROPS[groupOf(k)] }));
        const group = GROUPS[0][0], after = opts.map(o => o.group).lastIndexOf(group);
        opts.splice(after + 1, 0, { value: 'wn3-link', label: 'WeatherNext 3 Synoptic Tools (external) ↗', group, href: 'https://aiweatherguy.com/' });
        return opts;
    }

    // Side by side needs a product with a time slider and a second model to pair with
    const canCompare = st => { const p = PRODUCTS[st.product]; return !p.noCompare && p.models.length > 1 && p.build(p.models[0]).hours.length > 1; };
    const modelsOf = st => PRODUCTS[st.product].models;
    const panelOf = st => { const ps = PRODUCTS[st.product].panels; return ps && (ps[st.panel] ? st.panel : Object.keys(ps)[0]); };   // undefined for products without panels
    // Side by side partners: the other models on the same map, then the other maps of the same model
    const vsOptions = st => {
        const ps = PRODUCTS[st.product].panels, now = panelOf(st), m = modelsOf(st).includes(st.model) ? st.model : modelsOf(st)[0];
        const own = partners(modelsOf(st), m).map(v => ({ value: v, label: modelName(v) }));
        return ps && now !== 'all' ? own.concat(Object.keys(ps).filter(k => k !== now && k !== 'all').map(k => ({ value: 'panel:' + k, label: ps[k] }))) : own;
    };
    const mount = () => CMWViewer.mount(document.getElementById('viewer'), {
        selectors: [
            { key: 'product', label: 'Product', list: true, options: productOptions() },
            { key: 'model', label: 'Model', top: true, options: st => modelsOf(st).map(m => ({ value: m, label: modelName(m) })) },
            { key: 'panel', label: 'Map', top: true, options: st => { const ps = PRODUCTS[st.product].panels; return ps ? Object.keys(ps).map(k => ({ value: k, label: ps[k], short: PANEL_SHORT[k] })) : [{ value: '-', label: '-' }]; } },
            { key: 'layout', label: 'Layout (testing)', options: st => canCompare(st) ? [{ value: 'single', label: 'One map' }, { value: 'compare', label: 'Side by side' }] : [{ value: 'single', label: '-' }] },
            { key: 'vs', label: 'Compare with', options: st => st.layout === 'compare' && canCompare(st) ? vsOptions(st) : [{ value: '-', label: '-' }] },
        ],
        resolve(st) {
            const p = PRODUCTS[st.product];
            const m = p.models.includes(st.model) ? st.model : p.models[0];
            const panel = panelOf(st), panel2 = p.panels && /^panel:/.test(st.vs) ? st.vs.slice(6) : null;
            const info = typeof p.info === 'function' ? p.info(m) : p.info;
            const view = Object.assign({ title: p.title(m, panel), info }, p.build(m, panel));
            if (st.layout === 'compare' && canCompare(st) && panel2 && p.panels[panel2]) {
                Object.assign(view, {
                    title: `${modelName(m)}: ${p.panels[panel]} vs ${p.panels[panel2]}`,
                    compare: [panel, panel2].map(k => ({ label: p.panels[k], view: p.build(m, k) })),
                });
            } else if (st.layout === 'compare' && canCompare(st)) {
                const opts = partners(p.models, m), m2 = opts.includes(st.vs) ? st.vs : opts[0];
                Object.assign(view, {
                    title: p.panels && panel !== 'all' ? `${modelName(m)} vs ${modelName(m2)}: ${p.panels[panel]}` : `${p.title(m, panel)} vs ${modelName(m2)}`,
                    compare: [{ label: modelName(m), view: p.build(m, panel) }, { label: modelName(m2), view: p.build(m2, panel) }],
                });
            }
            return view;
        },
    });
    // The SST product needs its manifest; without it the rest of the page still works
    const SST_PRODUCT = PRODUCTS.sst;
    delete PRODUCTS.sst;
    const getManifest = url => fetch(url, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    getManifest(BASE + 'data/sst/manifest.json').then(m => {
        if (m && m.dates && m.dates.length) { sst = m; PRODUCTS.sst = SST_PRODUCT; }
        organize();
        mount();
    });
}());
