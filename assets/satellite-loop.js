// Satellite and Radar Loop page: two loops in the shared viewer (assets/model-viewer.js), so play, speed, the slider,
// zoom, swipe and Expand work the same as on the forecast tools pages.
//
//   pnw      COD GOES true color + radar, Pacific Northwest (the satellite-data branch root; older copy in the site)
//   airmass  COD GOES-West air mass RGB, North Pacific (the satellite-data branch, airmass/)
//
// Both are built by .github/workflows/update_satellite_loop.yml (scripts/build_cod_satellite_loop.py, then
// scripts/publish_satellite_frames.py): the last 6 hours, a frame about every 10 minutes. Each manifest lists
// {file, timestamp_utc}; a product whose manifest is missing is left out of the menu.
(function () {
    'use strict';
    const root = document.getElementById('viewer');
    if (!root || !window.CMWViewer) return;
    const REMOTE = root.dataset.remote || '';     // site.satellite_data_url
    const LOCAL = root.dataset.local;             // /assets/images/satellite
    const DATA = root.dataset.data;               // /assets/data/
    const bust = Math.floor(Date.now() / 300000); // raw.githubusercontent.com caches for 5 minutes
    const COD = 'https://weather.cod.edu/satrad/';

    function getJSON(url, ms) {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), ms || 8000);
        return fetch(url, { signal: ctl.signal }).then(r => (r.ok ? r.json() : null)).catch(() => null).finally(() => clearTimeout(t));
    }
    const usable = m => m && Array.isArray(m.frames) && m.frames.length ? m : null;

    // a manifest becomes a viewer product: the first frame is the "run", each frame an offset in hours from it
    function loopView(m, fileUrl) {
        const frames = m.frames.slice().sort((a, b) => a.timestamp_utc < b.timestamp_utc ? -1 : 1);
        const t0 = new Date(frames[0].timestamp_utc);
        const hours = frames.map(f => (new Date(f.timestamp_utc) - t0) / 3600e3);
        return {
            hours, runs: [t0], runExact: true, startAtEnd: true, frameScale: 0.35, clock: true,
            urlFor: (r, h) => fileUrl(frames[hours.indexOf(h)]),
        };
    }

    // ---- NWAC zones and our forecast areas, drawn over the Pacific Northwest frame ----
    // The COD image is an equirectangular map (longitude and latitude on straight, evenly spaced axes, longitude compressed by
    // cos 48.4N): the constants below were fitted to its coastline and state lines (median miss about 3 px of 1600, roughly
    // 2 to 3 km), so they are good for markers and regions, not for surveying. The frame is 1600 x 900 at full size.
    const NS = 'http://www.w3.org/2000/svg';
    const LON0 = -129.0123, PX_PER_LON = 93.2366, LAT0 = 50.1673, PX_PER_LAT = 140.5239;
    const px = (lon, lat) => [(lon - LON0) * PX_PER_LON, (LAT0 - lat) * PX_PER_LAT];
    function svgEl(tag, attrs, text) {
        const e = document.createElementNS(NS, tag);
        Object.keys(attrs).forEach(k => e.setAttribute(k, attrs[k]));
        if (text != null) e.textContent = text;
        return e;
    }
    const ringPath = ring => ring.map((c, i) => { const p = px(c[0], c[1]); return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join('') + 'Z';

    function buildOverlay(geo, live) {
        if (!geo && !live) return null;
        const svg = svgEl('svg', { viewBox: '0 0 1600 900', preserveAspectRatio: 'none', class: 'satellite-overlay' });
        const layers = { svg, zones: null, areas: null };
        if (geo) {
            const g = svgEl('g', {});
            (geo.features || []).forEach(f => {
                const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
                polys.forEach(poly => g.appendChild(svgEl('path', { d: poly.map(ringPath).join(''), fill: 'rgba(255,255,255,0.07)', stroke: '#ffffff', 'stroke-width': 2, 'stroke-dasharray': '7 4', 'fill-rule': 'evenodd' })));
                const ring = polys[0][0];
                const c = px(ring.reduce((a, q) => a + q[0], 0) / ring.length, ring.reduce((a, q) => a + q[1], 0) / ring.length);
                g.appendChild(svgEl('text', { x: c[0], y: c[1], 'text-anchor': 'middle', class: 'sat-label sat-zone-label' }, f.properties.zone));
            });
            svg.appendChild(g);
            layers.zones = g;
        }
        if (live) {
            const g = svgEl('g', {});
            (live.areas || []).forEach(a => {
                if (a.lat == null || a.lon == null) return;
                const p = px(a.lon, a.lat);
                g.appendChild(svgEl('circle', { cx: p[0], cy: p[1], r: 6, fill: '#f59e0b', stroke: '#0f172a', 'stroke-width': 2 }));
                g.appendChild(svgEl('text', { x: p[0] + 9, y: p[1] + 5, class: 'sat-label sat-area-label' }, a.name));
            });
            svg.appendChild(g);
            layers.areas = g;
        }
        return layers;
    }
    function applyOverlay(L, mode) {
        if (!L || mode === 'off') return null;
        if (L.zones) L.zones.style.display = '';
        if (L.areas) L.areas.style.display = mode === 'zones' ? 'none' : '';
        L.svg.classList.toggle('show-names', mode === 'names');
        return L.svg;
    }

    const INFO = {
        pnw: {
            what: 'GOES-West true color imagery (what the eye would see; at night, infrared cloud tops over city lights) with NEXRAD radar on top, for Washington, Oregon and southern British Columbia. A frame about every 10 minutes for the last 6 hours, rebuilt hourly.',
            how: 'Press play to watch clouds and showers move. Low clouds trapped in the Puget Sound and Columbia Basin show up as flat, smooth gray; convective showers as bright, lumpy cells with radar echoes. The dashed outlines are the NWAC forecast zones and the orange dots our forecast areas.',
            source: 'College of DuPage SatRad', sourceUrl: COD + '?parms=subregional-Pac_NW-truecolor-48-1-100-2&checked=radar-ushw-usint-map&colorbar=undefined',
        },
        airmass: {
            what: 'The GOES-West air mass RGB over the North Pacific, from Japan&rsquo;s longitude to the West Coast: three water vapor and infrared channels combined so the color tells the air mass. A frame about every 10 minutes for the last 6 hours, the same window as the regional loop.',
            how: 'Red and orange are dry, sinking air from the stratosphere: the jet and upper-level lows (a red patch wrapping into a swirl is a strengthening storm). Green is warm, moist tropical air; a green plume reaching toward the coast is an atmospheric river. Blue and purple are cold polar air, and white is thick, high cloud. Watch where the red dry slot and the green moisture meet: that is where the next storm is organizing.',
            source: 'College of DuPage SatRad', sourceUrl: COD + '?parms=global-npacwestlarge-airmass-48-1-100-1&checked=map&colorbar=undefined',
        },
    };

    Promise.all([
        REMOTE ? getJSON(`${REMOTE}/manifest.json?v=${bust}`) : null,
        REMOTE ? getJSON(`${REMOTE}/airmass/manifest.json?v=${bust}`) : null,
        getJSON(DATA + 'nwac_zones.geojson'),
        getJSON(DATA + 'live_conditions.json'),
    ]).then(async ([pnwRemote, amRemote, geo, live]) => {
        let pnw = null;
        if (usable(pnwRemote)) {
            pnw = loopView(pnwRemote, f => `${REMOTE}/${f.file}?v=${bust}`);
        } else {   // the older copy kept in the site itself
            const m = usable(await getJSON(`${LOCAL}/satellite_manifest.json?v=${Date.now()}`));
            if (m) { const ver = encodeURIComponent(m.updated_utc || Date.now()); pnw = loopView(m, f => `${LOCAL}/frames/${f.file}?v=${ver}`); }
            else pnw = { hours: [null], urlFor: () => `${LOCAL}/latest_frame.webp?v=${Date.now()}`, latestNote: 'The loop is not available right now; this is the latest single frame.' };
        }
        const am = usable(amRemote) ? loopView(amRemote, f => `${REMOTE}/airmass/${f.file}?v=${bust}`) : null;
        const layers = buildOverlay(geo, live);

        const products = [{ value: 'pnw', label: 'Pacific Northwest: true color + radar' }];
        if (am) products.push({ value: 'airmass', label: 'North Pacific: air mass' });
        const OVERLAYS = [
            { value: 'areas', label: 'Zones and areas' },
            { value: 'names', label: 'With names' },
            { value: 'zones', label: 'NWAC zones only' },
            { value: 'off', label: 'Off' },
        ];

        root.textContent = '';
        window.CMWViewer.mount(root, {
            compact: true,
            selectors: [
                { key: 'product', label: 'Loop', options: products },
                { key: 'overlay', label: 'Map overlay', options: st => (st.product === 'pnw' && layers ? OVERLAYS : [{ value: 'none', label: 'None' }]) },
            ],
            resolve(st) {
                if (st.product === 'airmass' && am) {
                    return Object.assign({}, am, { title: 'North Pacific air mass (GOES-West)', observed: 'Satellite observation, not a forecast.', info: INFO.airmass, fallbackUrl: INFO.airmass.sourceUrl });
                }
                return Object.assign({}, pnw, {
                    title: 'Pacific Northwest true color and radar (GOES-West + NEXRAD)', observed: 'Satellite and radar observation, not a forecast.',
                    info: INFO.pnw, fallbackUrl: INFO.pnw.sourceUrl, overlay: applyOverlay(layers, st.overlay),
                });
            },
        });
    });
}());
