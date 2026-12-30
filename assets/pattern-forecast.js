/* Tea Leaves page: scrollable 72-hour ECMWF anomaly maps, the storm-pattern call for each day, and a map of how much more or less water each zone can expect.
   Reads pattern_forecast.json, pattern_zones.json and frames/ from the forecast-data branch (data-remote), or from the local
   assets/forecast/ (data-local) when that is not reachable. Built by scripts/pattern_forecast.py. Mount point: #pf-viewer. */
(function () {
    'use strict';
    var root = document.getElementById('pf-viewer');
    if (!root) return;
    var NAMES = ['Deep low offshore to the southwest', 'Deep low in the Gulf of Alaska', 'Low far to the southwest', 'Low to the south, over California',
                 'Moderate low just to the north', 'Weaker low, far out in the Gulf of Alaska'];
    var SHORT = ['Deep, offshore SW', 'Deep, Gulf of Alaska', 'Far SW', 'South (California)', 'Just to the north', 'Weak, Gulf of Alaska'];
    var COLORS = ['#1e3c72', '#2f80ed', '#0f9d8a', '#e0a100', '#8b5cf6', '#d6457a'];
    var ZONES = ['Mt. Baker', 'Washington Pass', 'Stevens Pass', 'Hurricane Ridge', 'Blewett Pass', 'Snoqualmie Pass', 'Crystal', 'Paradise', 'White Pass', 'Mt. Hood'];
    var state = { view: 'map', mapPat: 0, fmode: 'blend', basins: null, land: null, selA: null, selF: null, model: 'eps', call: 'eps', left: [], ski: null, guide: null, home: null, kind: 'height_anom', i: 0, day: 0, fc: null, zones: null, base: '', timer: null };
    var ui = {};

    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
    function pad(n) { return ('00' + n).slice(-3); }
    function pct(x) { return Math.round(x * 100) + '%'; }
    function days() { return state.fc.models[state.call].days; }
    // How wet the day is: the median member's precipitation over the Cascades box, in inches of water.
    var WET = [[0.05, 'Dry'], [0.5, 'Slightly wet'], [1.5, 'Moderately wet'], [Infinity, 'Very wet']];
    function wetness(d) {
        var q = d.precip_mm.map(function (m) { return m / 25.4; }), v = q[1], i = 0;
        while (v >= WET[i][0]) i++;
        return { label: WET[i][1], dry: i === 0, inches: v, range: q,
                 tip: 'Median ' + v.toFixed(2) + ' in of water' + (d.members > 1 ? ' (middle half of members ' + q[0].toFixed(2) + '\u2013' + q[2].toFixed(2) + ')' : '') };
    }

    function chips(label, id, opts, key) {
        var g = el('div', 'ol-group'), l = el('span', 'ol-label', label), c = el('div', 'ol-chips');
        c.setAttribute('role', 'radiogroup'); l.id = id; c.setAttribute('aria-labelledby', id);
        opts.forEach(function (o) {
            var b = el('button', 'ol-chip', o[1]); b.type = 'button'; b.setAttribute('role', 'radio');
            b.setAttribute('aria-checked', state[key] === o[0] ? 'true' : 'false');
            b.addEventListener('click', function () {
                state[key] = o[0];
                Array.prototype.forEach.call(c.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
                render();
            });
            c.appendChild(b);
        });
        g.appendChild(l); g.appendChild(c);
        return g;
    }

    function stepIndexOfDay(d) {          // the 12 UTC frame of a forecast day
        for (var k = 0; k < state.fc.valid.length; k++) if (state.fc.valid[k].indexOf(d.label) === 0 && /12Z$/.test(state.fc.valid[k])) return k;
        return 0;
    }
    function setStep(i) {
        state.i = i; ui.range.value = i;
        renderMap();
    }

    // ---- the answer: who this storm favors, beside the forecast snow. Pattern days are 4 PM to 4 PM Pacific, the same 24 hours as the snowfall.
    var SKI = { 'Mt. Baker': 'baker', 'Washington Pass': 'washington_pass', 'Stevens Pass': 'stevens', 'Hurricane Ridge': 'hurricane', 'Blewett Pass': 'blewett',
                'Snoqualmie Pass': 'snoqualmie', 'Crystal': 'crystal', 'Paradise': 'paradise', 'White Pass': 'white_pass', 'Mt. Hood': 'hood_timberline' };   // Timberline: beside the Mt. Hood station the patterns were built from
    var HOME_KEY = 'cmw-home', RUN_MAX_AGE_H = 30, SNOW_MAX_AGE_H = 18;
    function pacificToday() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
    function runTime() { return Date.parse(state.fc.init.replace(' ', 'T').replace(/Z$/, ':00:00Z')); }
    function pacific(ms) {
        return new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }) + ' Pacific (' + new Date(ms).toISOString().slice(11, 13) + 'Z)';
    }
    function hoursOld(ms) { return (Date.now() - ms) / 3600e3; }
    function skiZone(z) { return state.ski && !state.ski.mock && state.ski.zones.filter(function (q) { return q.id === SKI[z]; })[0]; }
    function snowOn(z, date) { var q = skiZone(z); return (q && q.days.filter(function (d) { return d.date === date; })[0]) || null; }
    function driveTo(z) { var q = skiZone(z); return q && q.drive_hours ? q.drive_hours[state.home] : null; }
    function names(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }

    // ---- the call: water above or below each area's usual storm, from the day's 500 hPa wind and 850 hPa temperature (scripts/storm_guide.py).
    var LEAN = 10, CAP = 60, SIDE = { S: 'South', SW: 'Southwest', W: 'West', NW: 'Northwest' };
    function guided(d) { return state.guide && state.guide.formula && d.flow ? d.flow : null; }
    function bonus(d, z) {
        var f = state.guide.formula, a = f.areas[z], x = [d.flow.sn_m, d.flow.ew_m, d.flow.t850_c].map(function (q, i) { return (q - f.mean[i]) / f.sd[i]; });
        var X = [1, x[0], x[1], x[2], x[0] * x[0], x[1] * x[1], x[0] * x[1], x[0] * x[2], x[1] * x[2], x[2] * x[2]], inches = -a.base_in;
        X.forEach(function (q, i) { inches += q * a.coef[i]; });
        var p = Math.max(-CAP, Math.min(CAP, 100 * inches / a.usual_in));
        return { pct: p, sig: Math.abs(p) >= LEAN };
    }
    function sector(dir) { return Object.keys(state.guide.sectors).filter(function (k) { return dir >= state.guide.sectors[k][0] && dir < state.guide.sectors[k][1]; })[0] || null; }
    function cellKey(d) { var s = sector(d.flow.dir); if (!s) return null; var k = s + (d.flow.t850_c < state.guide.cold_c ? '_cold' : '_mild'); return state.guide.cells[k] ? k : s + '_all'; }
    function compass(deg) { return ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(deg / 45) % 8]; }
    function degC(t) { return (t < 0 ? '\u2212' : '') + Math.abs(t).toFixed(0) + ' \u00B0C'; }

    // ---- powder: new-snow density from the area's temperature, the LaChapelle (1962) fit as given by
    // Helfricht et al. (2018), kept between 6% and 20% water. Storm total: this day and the snowy days just before it.
    var DEEP_IN = 24, DEEP_FACTOR = 0.6;
    function density(tF) {
        var t = (tF - 32) / 1.8; if (t > 0.5) return 20;
        return Math.max(6, Math.min(20, (50 + 1.7 * Math.pow(Math.max(t + 15, 0), 1.5)) / 10));
    }
    function powder(z, date) {
        var q = skiZone(z), s = snowOn(z, date); if (!s || s.new_snow_in == null || s.temp_f == null) return null;
        var t = (s.temp_f - 32) / 1.8, total = 0;
        for (var i = q.days.indexOf(s); i >= 0 && q.days[i].new_snow_in >= 1; i--) total += q.days[i].new_snow_in;
        var cold = Math.max(0, Math.min(1, -t / 3)), amount = total > DEEP_IN ? DEEP_FACTOR : Math.min(total / 6, 1);
        return { water: density(s.temp_f), label: s.new_snow_in < 0.5 ? null : t <= -3 ? 'Light' : t <= -1 ? 'Medium' : t <= 0.5 ? 'Heavy' : 'Wet', total: total, score: s.new_snow_in < 1 ? 0 : cold * amount };
    }

    function renderAnswer() {
        var box = ui.answer, d = days()[state.day], w = wetness(d), cs = called(d), flow = guided(d), known = flow || cs.length;
        box.textContent = '';
        var rows = ZONES.map(function (z) {
            var v = w.dry || !known ? null : flow ? bonus(d, z) : forecastValue(d, cs.length > 1 ? 'blend' : cs[0], z), s = snowOn(z, d.date);
            return { z: z, v: v, group: !v ? 'all' : v.sig && v.pct > 0 ? 'more' : v.sig && v.pct < 0 ? 'less' : 'usual', snow: s ? s.new_snow_in : null, level: s ? s.snow_level_ft : null, powder: powder(z, d.date), drive: driveTo(z) };
        });
        var of = function (g) { return rows.filter(function (r) { return r.group === g; }); };
        var bySnow = function (a, b) { return (b.snow == null ? -1 : b.snow) - (a.snow == null ? -1 : a.snow); };
        var more = of('more').sort(function (a, b) { return b.v.pct - a.v.pct; }), less = of('less').sort(function (a, b) { return a.v.pct - b.v.pct; });
        var deepest = rows.filter(function (r) { return r.snow != null && r.snow >= 0.5; }).sort(bySnow)[0];
        var amount = w.label + ': about ' + w.inches.toFixed(2) + ' in of water across the Cascades.';

        var top = Math.max.apply(null, cs.map(function (k) { return d.votes[k]; }).concat([0])), share = top / d.members;
        box.appendChild(el('h2', 'pf-head', w.dry ? 'Mostly dry, so no storm to call.' : !known ? 'Wet, but this storm has no clear favorite.'
            : more.length ? 'This storm ' + (flow || share >= 0.4 ? 'leans' : 'may lean') + ' toward ' + names(more.slice(0, 3).map(function (r) { return r.z; })) + '.' : 'No area stands out in this storm.'));
        if (!w.dry && known) {
            if (less.length) box.appendChild(el('p', null, names(less.slice(0, 2).map(function (r) { return r.z; })) + (less.length > 1 ? ' tend' : ' tends') + ' to get less than usual.'));
            var c = el('p');
            if (flow) {
                c.appendChild(el('strong', null, 'Why: '));
                c.appendChild(document.createTextNode(compass(flow.dir) + ' wind near 18,000 ft (' + flow.kt + ' kt) and ' + degC(flow.t850_c) + ' near 5,000 ft, a ' + (flow.t850_c < state.guide.cold_c ? 'cold' : 'mild') + ' storm for the Cascades.'));
            } else c.appendChild(el('strong', null, (share >= 0.8 ? 'High' : share >= 0.4 ? 'Medium' : 'Low') + ' confidence: '));
            if (!flow) c.appendChild(document.createTextNode(d.members > 1 ? top + ' of ' + d.members + ' forecasts match ' + (cs.length > 1 ? 'the leading storm type.' : 'this storm type.') : 'from a single forecast.'));
            box.appendChild(c);
        } else if (!w.dry) box.appendChild(el('p', null, 'The forecasts do not match any of our six storm types, so go by the forecast snow below.'));
        if (deepest) box.appendChild(el('p', null, 'Most snow in the forecast: ' + deepest.z + ', ' + deepest.snow.toFixed(1) + ' in.'));
        var oldSnow = !state.ski || !state.ski.forecast || hoursOld(Date.parse(state.ski.forecast.cycle_utc.replace(/Z$/, ':00Z'))) > SNOW_MAX_AGE_H;
        var best = oldSnow ? null : rows.filter(function (r) { return r.powder && r.powder.score >= 0.25; }).sort(function (a, b) { return b.powder.score - a.powder.score || b.snow - a.snow; })[0];
        if (best) box.appendChild(el('p', null, 'Best powder chance: ' + best.z + ', ' + best.snow.toFixed(1) + ' in of ' + best.powder.label.toLowerCase() + ' snow.'));
        var deep = oldSnow ? [] : rows.filter(function (r) { return r.powder && r.powder.total > DEEP_IN; });
        if (deep.length) box.appendChild(el('p', null, 'Over 24 in from this storm: ' + names(deep.map(function (r) { return r.z + ' (' + r.powder.total.toFixed(0) + ' in)'; })) + '. That can be too deep to ski well right away, and great a few days later.'));
        box.appendChild(el('p', 'pf-legend', amount));

        var t = el('table', 'pf-list'), th = el('thead'), hr = el('tr');
        ['Area', 'New snow', 'Snow type', 'Vs. usual storm', 'Drive'].forEach(function (h) { var x = el('th', null, h); x.scope = 'col'; hr.appendChild(x); });
        th.appendChild(hr); t.appendChild(th);
        [['more', '\u25B2 More than usual'], ['usual', 'About usual'], ['less', '\u25BC Less than usual'], ['all', null]].forEach(function (g) {
            var rs = of(g[0]).sort(bySnow); if (!rs.length) return;
            var tb = el('tbody');
            if (g[1]) { var gr = el('tr'), gh = el('th', 'pf-group pf-group--' + g[0], g[1]); gh.colSpan = 5; gh.scope = 'rowgroup'; gr.appendChild(gh); tb.appendChild(gr); }
            rs.forEach(function (r) {
                var tr = el('tr'), n = el('th', null, r.z + (r.z === 'Mt. Hood' ? ' (Timberline)' : '')); n.scope = 'row'; tr.appendChild(n);
                if (r.level != null) n.appendChild(el('small', null, 'Snow level ' + r.level.toLocaleString('en-US') + '\u00A0ft'));
                tr.appendChild(el('td', 'pf-snow', r.snow == null ? '–' : r.snow.toFixed(1) + ' in'));
                var k = el('td', null, r.powder && r.powder.label || '–'); if (r.powder && r.powder.label) k.appendChild(el('small', null, r.powder.water.toFixed(0) + '% water')); tr.appendChild(k);
                var b = el('td', null, r.v ? spct(r.v.pct) : '–'); if (r.v) { b.style.background = shade(r.v.pct); b.style.color = Math.abs(r.v.pct) / SCALE > 0.75 && r.v.pct > 0 ? '#fff' : '#1e293b'; } tr.appendChild(b);
                tr.appendChild(el('td', null, r.drive == null ? '–' : r.drive.toFixed(1) + ' h'));
                tb.appendChild(tr);
            });
            t.appendChild(tb);
        });
        var wrap = el('div', 'pf-tablewrap'); wrap.appendChild(t); box.appendChild(wrap);
        var noSnow = rows.every(function (r) { return r.snow == null; });
        box.appendChild(el('p', 'pf-legend', noSnow ? 'Forecast snowfall is not available for this day.' : 'New snow is the National Blend of Models forecast for the 24 hours ending 4 PM' + (state.ski.forecast ? ', from ' + pacific(Date.parse(state.ski.forecast.cycle_utc.replace(/Z$/, ':00Z'))) : '') + '. “Vs. usual storm” is water compared with what that area normally gets, not with other areas: a small bonus somewhere snowy can still beat a big one somewhere dry.'));
        if (!noSnow && oldSnow) box.appendChild(el('p', 'ol-fail', 'The snowfall forecast has not updated on schedule, so these amounts may be out of date.'));
    }

    function build() {
        var fc = state.fc, models = Object.keys(fc.models);
        state.call = fc.models.eps ? 'eps' : models[0];                    // the storm call always uses the ensemble when there is one
        var opts = [['eps', 'Ensemble mean'], ['det', 'Single forecast']].filter(function (o) { return models.indexOf(o[0]) >= 0; });
        if (!opts.some(function (o) { return o[0] === state.model; })) state.model = opts[0][0];
        state.left = days().map(function (d, k) { return k; }).filter(function (k) { return days()[k].date >= pacificToday(); });
        if (!state.left.length) {
            root.appendChild(el('p', 'ol-fail', 'No current storm forecast. The last run (' + pacific(runTime()) + ') only covers days that have passed. Please check back later.'));
        } else {
            var wet = state.left.filter(function (k) { return !wetness(days()[k]).dry; });
            state.day = wet.length ? wet[0] : state.left[0];
            state.i = stepIndexOfDay(days()[state.day]);
            if (hoursOld(runTime()) > RUN_MAX_AGE_H) {
                var old = el('p', 'ol-fail'); old.setAttribute('role', 'alert');
                old.appendChild(el('strong', null, 'This forecast is out of date. '));
                old.appendChild(document.createTextNode('It is from ' + pacific(runTime()) + ', about ' + Math.round(hoursOld(runTime())) + ' hours ago. Newer forecasts may look different.'));
                root.appendChild(old);
            }
            var bar = el('div', 'ol-ctrl');
            if (state.ski && !state.ski.mock) {
                var g = el('div', 'ol-group'), l = el('label', 'ol-label', 'Where are you driving from?'), s = el('select', 'pf-home');
                s.id = 'pf-home'; l.htmlFor = 'pf-home';
                var o = state.ski.origins; state.home = o.seattle_c ? 'seattle_c' : Object.keys(o)[0];
                try { var h = localStorage.getItem(HOME_KEY); if (h && o[h]) state.home = h; } catch (e) {}
                Object.keys(o).forEach(function (k) { var x = el('option', null, o[k]); x.value = k; x.selected = k === state.home; s.appendChild(x); });
                s.addEventListener('change', function () { state.home = s.value; try { localStorage.setItem(HOME_KEY, s.value); } catch (e) {} renderAnswer(); });
                g.appendChild(l); g.appendChild(s); bar.appendChild(g);
            }
            root.appendChild(bar);
            ui.days = el('div', 'pf-days'); ui.days.setAttribute('role', 'group'); ui.days.setAttribute('aria-label', 'Day');
            root.appendChild(ui.days);
            var lay = el('div', 'pf-layout');
            ui.answer = el('div', 'pf-answer'); ui.answer.setAttribute('aria-live', 'polite');
            ui.zones = el('div', 'pf-zones');
            lay.appendChild(ui.answer); lay.appendChild(ui.zones); root.appendChild(lay);
            var next = el('p', 'pf-next'), a = el('a', null, 'Find the area that suits you in the ' + (root.getAttribute('data-finder-name') || 'Fun Finder')); a.href = root.getAttribute('data-finder'); next.appendChild(a); root.appendChild(next);
        }

        var more = el('details', 'pf-all'); more.appendChild(el('summary', null, 'Weather maps behind the call'));
        var left = el('div', 'pf-left'), ctrl = el('div', 'ol-ctrl');
        ctrl.appendChild(chips('Forecast', 'pf-l-model', opts, 'model'));
        ctrl.appendChild(chips('Map', 'pf-l-kind', [['height_anom', '500 hPa height'], ['t850_anom', '850 hPa temperature']], 'kind'));
        left.appendChild(ctrl);

        var fig = el('figure', 'pf-fig');
        ui.img = el('img', 'PlotFormat'); ui.img.alt = 'ECMWF forecast anomaly map';
        ui.cap = el('figcaption');
        fig.appendChild(ui.img); fig.appendChild(ui.cap);
        left.appendChild(fig);

        var row = el('div', 'pf-slider');
        ui.play = el('button', 'ol-chip', 'Play'); ui.play.type = 'button';
        ui.range = el('input'); ui.range.type = 'range'; ui.range.min = 0; ui.range.max = fc.steps.length - 1; ui.range.value = state.i; ui.range.setAttribute('aria-label', 'Forecast hour');
        ui.when = el('output', 'pf-when'); ui.when.setAttribute('for', 'pf-range'); ui.range.id = 'pf-range';
        row.appendChild(ui.play); row.appendChild(ui.range); row.appendChild(ui.when);
        left.appendChild(row);
        ui.range.addEventListener('input', function () { stop(); setStep(+ui.range.value); });
        ui.play.addEventListener('click', function () {
            if (state.timer) return stop();
            ui.play.textContent = 'Pause';
            state.timer = setInterval(function () { setStep((state.i + 1) % fc.steps.length); }, 1000);
        });
        more.appendChild(left); root.appendChild(more);
        ui.maps = more;
        more.addEventListener('toggle', function () { if (more.open) renderMap(); else stop(); });      // the frames are only fetched when someone opens this

        if (state.guide) {
            var gd = el('details', 'pf-all'); gd.appendChild(el('summary', null, 'Storm guide: which winds favor which areas'));
            ui.guide = el('div'); gd.appendChild(ui.guide); root.appendChild(gd);
        }

        ui.all = el('details', 'pf-all');
        ui.all.appendChild(el('summary', null, 'What the six storm types mean for each zone'));
        ui.allbody = el('div'); ui.all.appendChild(ui.allbody);
        root.appendChild(ui.all);
        render();
    }

    function stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; ui.play.textContent = 'Play'; } }

    function render() {
        renderMap(); renderDays(); renderZones();
    }

    function renderMap() {
        if (!ui.maps.open) return;
        var fc = state.fc, s = fc.steps[state.i];
        ui.img.src = state.base + 'frames/' + state.model + '_' + state.kind + '_' + pad(s) + '.png';
        ui.when.textContent = pacific(runTime() + s * 3600e3);
        var what = state.kind === 'height_anom'
            ? 'Shading: 500 hPa height anomaly in standard deviations (blue = lower than normal). Black lines: height (dam). Red line: 0 °C at 850 hPa.'
            : 'Shading: 850 hPa temperature anomaly in kelvin. Dashed line: 0 °C. Grey lines: 500 hPa height (dam).';
        var note = state.model === 'eps' ? ' Mean of the 50 members; dots where at least 90% of them agree on the sign.' : ' One forecast.';
        ui.cap.textContent = what + note + ' Star = the Cascades. Run: ' + pacific(runTime()) + '.';
    }

    function renderDays() {
        if (!ui.days) return;
        ui.days.textContent = '';
        state.left.forEach(function (k) {
            var d = days()[k], on = k === state.day, w = wetness(d);
            var b = el('button', 'pf-day' + (on ? ' pf-day--on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', on ? 'true' : 'false');
            b.appendChild(el('strong', null, d.label)); b.appendChild(el('span', 'pf-storm', w.label)); b.title = w.tip;
            b.addEventListener('click', function () { stop(); state.day = k; setStep(stepIndexOfDay(d)); renderDays(); renderZones(); ui.days.children[state.left.indexOf(k)].focus(); });
            ui.days.appendChild(b);
        });
    }

    function called(d) {
        return Object.keys(d.votes).filter(function (k) { return k !== 'none' && d.votes[k] / d.members >= 0.25; })
            .sort(function (a, b) { return d.votes[b] - d.votes[a]; });
    }

    // Cell shading: blue where the average storm in this pattern brings more water than a normal storm (as a share of the zone's usual storm),
    // yellow for less; a dark outline marks the ones the resampling says are not chance.
    var SCALE = 40, BLUE = [37, 99, 235], YELLOW = [234, 179, 8];
    function shade(v) {
        var t = Math.min(Math.abs(v) / SCALE, 1), c = v >= 0 ? BLUE : YELLOW;
        return 'rgb(' + c.map(function (x) { return Math.round(255 + (x - 255) * t * 0.85); }).join(',') + ')';
    }
    function spct(v) { var n = Math.round(v); return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n) + '%'; }
    function signed(v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2); }

    function pill(r, info, z) {
        var on = state.selA && state.selA.z === z && state.selA.p === r.pattern;
        var td = el('td', 'pf-cell' + (r.verdict !== 'average' ? ' pf-sig' : '') + (on ? ' pf-sel' : ''));
        td.style.background = shade(r.shift_pct);
        td.style.color = Math.abs(r.shift_pct) / SCALE > 0.75 ? '#fff' : '#1e293b';
        td.textContent = spct(r.shift_pct);
        td.tabIndex = 0; td.setAttribute('role', 'button');
        td.title = z + ', pattern ' + r.pattern + ': click for the picture';
        function pick() { state.selA = on ? null : { z: z, p: r.pattern }; if (state.selA) state.mapPat = r.pattern; renderMatrix(); }
        td.addEventListener('click', pick);
        td.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        return td;
    }

    var SVGNS = 'http://www.w3.org/2000/svg';
    function sv(tag, attrs, text) {
        var e = document.createElementNS(SVGNS, tag);
        for (var k in attrs) e.setAttribute(k, attrs[k]);
        if (text != null) e.textContent = text;
        return e;
    }
    // One cell as a picture: the usual spread of storm days (dashed) against this pattern's (solid); in the two tails, solid colour where the
    // pattern has more days than usual and hatching where it has fewer. The ticks on the axis are the average storm.
    function cellFigure(z, p) {
        var info = state.zones.zones[z], r = info.patterns[p], X = state.zones.grid, T = state.zones.threshold_in;
        var W = 440, left = 14, right = 14, top = 54, plotH = 170, bottom = top + plotH, pw = W - left - right;
        var fa = info.all.f, fp = r.f, ymax = Math.max.apply(null, fa.concat(fp)) * 1.08;
        function px(x) { return left + (x - X[0]) / (X[X.length - 1] - X[0]) * pw; }
        function py(y) { return bottom - y / ymax * plotH; }
        function pt(j, y) { return px(X[j]).toFixed(1) + ' ' + py(y).toFixed(1); }
        function line(f) { return f.map(function (y, i) { return (i ? 'L' : 'M') + pt(i, y); }).join(' '); }
        function band(upper, lower, inTail) {
            var xs = [], i;
            for (i = 0; i < X.length; i++) if (inTail(X[i])) xs.push(i);
            if (!xs.length) return '';
            var up = xs.map(function (j) { return pt(j, upper(j)); });
            var lo = xs.slice().reverse().map(function (j) { return pt(j, lower(j)); });
            return 'M' + up.join(' L') + ' L' + lo.join(' L') + ' Z';
        }
        var gain = function (j) { return Math.max(fp[j] - fa[j], 0); }, loss = function (j) { return Math.max(fa[j] - fp[j], 0); };
        var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + (bottom + 82), role: 'img', 'class': 'pf-svg',
                              'aria-label': z + ', pattern ' + p + ': storm-day water against the zone’s usual' });
        var defs = sv('defs', {});
        [['pf-hy', '#a16207'], ['pf-hb', '#1e40af']].forEach(function (h) {
            var pat = sv('pattern', { id: h[0], width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
            pat.appendChild(sv('line', { x1: 0, y1: 0, x2: 0, y2: 7, stroke: h[1], 'stroke-width': 2 }));
            defs.appendChild(pat);
        });
        svg.appendChild(defs);
        svg.appendChild(sv('text', { x: left, y: 22, 'class': 'pf-svg-title' }, z + ' · Pattern ' + p));
        svg.appendChild(sv('path', { d: 'M' + px(X[0]).toFixed(1) + ' ' + bottom + ' ' + line(fa).replace(/^M/, 'L') + ' L' + px(X[X.length - 1]).toFixed(1) + ' ' + bottom + ' Z', fill: '#e2e8f0' }));
        [[function (x) { return x < -T; }, '#eab308', 'url(#pf-hy)'], [function (x) { return x > T; }, '#2563eb', 'url(#pf-hb)']].forEach(function (g) {
            svg.appendChild(sv('path', { d: band(function (j) { return fa[j] + gain(j); }, function (j) { return fa[j]; }, g[0]), fill: g[1] }));
            svg.appendChild(sv('path', { d: band(function (j) { return fa[j]; }, function (j) { return fa[j] - loss(j); }, g[0]), fill: g[2] }));
        });
        svg.appendChild(sv('path', { d: line(fa), fill: 'none', stroke: '#475569', 'stroke-width': 2, 'stroke-dasharray': '6 4' }));
        svg.appendChild(sv('path', { d: line(fp), fill: 'none', stroke: '#1e293b', 'stroke-width': 3 }));
        [-T, T].forEach(function (x) { svg.appendChild(sv('line', { x1: px(x), x2: px(x), y1: top - 8, y2: bottom, stroke: '#64748b', 'stroke-dasharray': '2 3' })); });
        [[(X[0] - T) / 2, 'Under'], [0, 'Average'], [(X[X.length - 1] + T) / 2, 'Over']].forEach(function (l) {
            svg.appendChild(sv('text', { x: px(l[0]), y: top - 14, 'text-anchor': 'middle', 'class': 'pf-svg-note' }, l[1]));
        });
        svg.appendChild(sv('line', { x1: left, x2: left + pw, y1: bottom, y2: bottom, stroke: '#94a3b8' }));
        [-1, 0, 1, 2].forEach(function (x) {
            svg.appendChild(sv('text', { x: px(x), y: bottom + 20, 'text-anchor': 'middle', 'class': 'pf-svg-note' }, x > 0 ? '+' + x : x < 0 ? '−' + Math.abs(x) : '0'));
        });
        svg.appendChild(sv('text', { x: left + pw / 2, y: bottom + 40, 'text-anchor': 'middle', 'class': 'pf-svg-note' }, 'Water vs. usual (inches)'));
        svg.appendChild(sv('line', { x1: px(info.all.mean), x2: px(info.all.mean), y1: bottom - 14, y2: bottom, stroke: '#475569', 'stroke-width': 3, 'stroke-dasharray': '3 2' }));
        svg.appendChild(sv('line', { x1: px(r.mean), x2: px(r.mean), y1: bottom - 22, y2: bottom, stroke: '#1e293b', 'stroke-width': 4 }));
        var ly = bottom + 66, lx = left;
        function item(draw, label, w) { draw(lx, ly); svg.appendChild(sv('text', { x: lx + 26, y: ly + 5, 'class': 'pf-svg-note' }, label)); lx += w; }
        item(function (x, y) { svg.appendChild(sv('line', { x1: x, x2: x + 20, y1: y, y2: y, stroke: '#1e293b', 'stroke-width': 3 })); }, 'Pattern ' + p, 104);
        item(function (x, y) { svg.appendChild(sv('line', { x1: x, x2: x + 20, y1: y, y2: y, stroke: '#475569', 'stroke-width': 2, 'stroke-dasharray': '5 3' })); }, 'All storms', 112);
        item(function (x, y) { svg.appendChild(sv('rect', { x: x, y: y - 6, width: 20, height: 12, fill: '#2563eb' })); }, 'More', 74);
        item(function (x, y) { svg.appendChild(sv('rect', { x: x, y: y - 6, width: 20, height: 12, fill: 'url(#pf-hb)' })); }, 'Fewer', 70);
        return svg;
    }

    // key is 'selF' (the forecast map) or 'selA' (the all-patterns dropdown); each keeps its own picture.
    function cellPanel(key, rerender) {
        var sel = state[key];
        if (!sel) return null;
        var box = el('div', 'pf-cellfig');
        var z = sel.z, p = sel.p, info = state.zones.zones[z], r = info.patterns[p];
        var close = el('button', 'pf-close', '×'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
        close.addEventListener('click', function () { state[key] = null; rerender(); });
        box.appendChild(close);
        box.appendChild(cellFigure(z, p));
        box.appendChild(el('p', 'pf-cellnote', 'Over: ' + pct(r.p_over) + ' of days (usually ' + pct(info.base_over) + ').  Under: ' + pct(r.p_under) + ' (usually ' + pct(info.base_under) + ').'));
        box.appendChild(el('p', 'pf-cellnote', 'Average storm: ' + spct(r.shift_pct) + ' water vs. a normal storm (' + signed(r.shift_in) + ' in on a usual ' + info.typical_in.toFixed(1) + ' in).'));
        return box;
    }

    function scaleLegend() {
        var l = el('div', 'pf-scale');
        l.appendChild(el('span', null, 'Less water'));
        var bar = el('span', 'pf-scalebar'); l.appendChild(bar);
        l.appendChild(el('span', null, 'More water'));
        return l;
    }

    // ---- the zone map: Washington / BC / Oregon basemap, each zone's watershed coloured by its shift. opts: value(z) -> {pct, sig}, sel (key), onPick(z).
    var HUC = { 'Mt. Baker': '17110004', 'Washington Pass': '17020008', 'Stevens Pass': '17110009', 'Hurricane Ridge': '17110020', 'Blewett Pass': '17020011',
                'Snoqualmie Pass': '17110010', 'Crystal': '17110014', 'Paradise': '17110015', 'White Pass': '17080004', 'Mt. Hood': '17070105' };
    var LABEL_OFF = { 'Stevens Pass': [-30, -38, 'end'], 'Blewett Pass': [44, -8, 'start'], 'Snoqualmie Pass': [-40, 18, 'end'],
                      'Crystal': [50, -18, 'start'], 'Paradise': [-40, 20, 'end'], 'White Pass': [38, 14, 'start'] };
    function rings(g) { return g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map(function (c) { return c[0]; }); }
    function mapView(opts) {
        var wrap = el('div', 'pf-mapwrap'), feats = state.basins.features, byHuc = {};
        feats.forEach(function (f) { byHuc[f.properties.huc8] = f; });
        var bb = [-124.9, 45.05, -119.4, 49.45];                          // the part of the basemap that is shown: the zones with a little margin
        var k = Math.cos(47 * Math.PI / 180), W = 520, pad = 0, sc = (W - 2 * pad) / ((bb[2] - bb[0]) * k), H = Math.round((bb[3] - bb[1]) * sc + 2 * pad);
        function X(lon) { return pad + (lon - bb[0]) * k * sc; }
        function Y(lat) { return H - pad - (lat - bb[1]) * sc; }
        function ringPath(r) { return 'M' + r.map(function (c) { return X(c[0]).toFixed(1) + ' ' + Y(c[1]).toFixed(1); }).join(' L') + ' Z'; }
        var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'class': 'pf-svg', 'aria-label': 'Cascades zones coloured by how much more or less water the pattern brings' });
        svg.appendChild(sv('rect', { x: 0, y: 0, width: W, height: H, fill: '#e3edf7' }));
        if (state.land) {
            Object.keys(state.land.states).forEach(function (name) {
                svg.appendChild(sv('path', { d: state.land.states[name].map(ringPath).join(' '), fill: '#f8fafc', 'fill-rule': 'evenodd', stroke: '#9aa7b8', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }));
            });
            [['BRITISH COLUMBIA', -122.4, 49.72], ['WASHINGTON', -119.95, 46.55], ['OREGON', -121.9, 45.14]].forEach(function (l) {
                svg.appendChild(sv('text', { x: X(l[1]), y: Y(l[2]), 'text-anchor': 'middle', 'class': 'pf-map-state' }, l[0]));
            });
            svg.appendChild(sv('text', { x: X(-125.3), y: Y(46.9), 'class': 'pf-map-state pf-map-sea' }, 'PACIFIC'));
        }
        ZONES.forEach(function (z) {
            var f = byHuc[HUC[z]], info = state.zones.zones[z]; if (!f || !info) return;
            var v = opts.value(z), sel = state[opts.sel], on = sel && sel.z === z;
            var g = sv('g', { tabindex: 0, role: 'button', 'class': 'pf-basin' + (on ? ' pf-basin--on' : ''), 'aria-label': z + ': ' + spct(v.pct) });
            g.appendChild(sv('path', { d: rings(f.geometry).map(ringPath).join(' '), fill: shade(v.pct), 'fill-opacity': 0.94, stroke: v.sig ? '#1e293b' : '#64748b', 'stroke-width': v.sig ? 2.5 : 1.1 }));
            var ring = rings(f.geometry).slice().sort(function (a, b) { return b.length - a.length; })[0], cx = 0, cy = 0;
            ring.forEach(function (c) { cx += c[0]; cy += c[1]; });
            cx = X(cx / ring.length); cy = Y(cy / ring.length);
            var off = LABEL_OFF[z], dark = !off && Math.abs(v.pct) / SCALE > 0.75, lx = cx, ly = cy, anchor = 'middle';
            if (off) {                                           // crowded zones: label pulled out beside the basin, joined by a short line
                lx = cx + off[0]; ly = cy + off[1]; anchor = off[2];
                g.appendChild(sv('line', { x1: cx, y1: cy, x2: lx - (anchor === 'end' ? -3 : anchor === 'start' ? 3 : 0), y2: ly - 6, stroke: '#475569', 'stroke-width': 1 }));
                g.appendChild(sv('circle', { cx: cx, cy: cy, r: 2.8, fill: '#1e293b' }));
            }
            g.appendChild(sv('text', { x: lx, y: ly - 2, 'text-anchor': anchor, 'class': 'pf-map-val' + (dark ? ' pf-map-val--light' : '') }, spct(v.pct)));
            g.appendChild(sv('text', { x: lx, y: ly + 15, 'text-anchor': anchor, 'class': 'pf-map-name' + (dark ? ' pf-map-val--light' : '') }, z));
            function pick() { opts.onPick(z); }
            g.addEventListener('click', pick);
            g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
            svg.appendChild(g);
        });
        wrap.appendChild(svg);
        return wrap;
    }

    function chipRow(label, opts, current, onpick) {
        var g = el('div', 'ol-group'), c = el('div', 'ol-chips'); c.setAttribute('role', 'radiogroup');
        g.appendChild(el('span', 'ol-label', label)); g.appendChild(c);
        opts.forEach(function (o) {
            var b = el('button', 'ol-chip', o[1]); b.type = 'button'; b.setAttribute('role', 'radio'); b.title = o[2] || '';
            b.setAttribute('aria-checked', current === o[0] ? 'true' : 'false');
            b.addEventListener('click', function () { onpick(o[0]); });
            c.appendChild(b);
        });
        return g;
    }

    // ---- the forecast output: the map for the selected day, blended over the ensemble's pattern votes (or one pattern)
    function forecastValue(d, mode, z) {
        var info = state.zones.zones[z];
        if (mode !== 'blend') { var r = info.patterns[+mode]; return { pct: r.shift_pct, sig: r.verdict !== 'average' }; }
        var pcts = 0, verd = [];
        for (var p = 0; p < NAMES.length; p++) {
            var w = (d.votes[p] || 0) / d.members; if (!w) continue;
            pcts += w * info.patterns[p].shift_pct;
            if (w >= 0.25) verd.push(info.patterns[p].verdict);
        }
        return { pct: pcts, sig: verd.length > 0 && verd[0] !== 'average' && verd.every(function (v) { return v === verd[0]; }) };
    }

    function renderZones() {
        renderMatrix(); renderGuide();
        if (!ui.zones || !state.zones) return;
        ui.zones.textContent = '';
        renderAnswer();
        var d = days()[state.day], cs = called(d);
        var w = wetness(d);
        if (w.dry || !(cs.length || guided(d))) return;                    // the answer beside this already says why there is no map
        if (!state.basins) { ui.zones.appendChild(el('p', 'pf-msg', 'The zone map is not available right now; see the table under “What the six storm types mean for each zone”.')); return; }
        if (guided(d)) {
            ui.zones.appendChild(el('p', 'pf-maptitle', d.label + ': ' + compass(d.flow.dir) + ' wind, ' + w.label.toLowerCase() + ' (' + w.inches.toFixed(2) + ' in)'));
            ui.zones.appendChild(mapView({ sel: 'selF', value: function (z) { return bonus(d, z); }, onPick: function (z) { state.selF = state.selF && state.selF.z === z ? null : { z: z }; renderZones(); } }));
            ui.zones.appendChild(scaleLegend());
            ui.zones.appendChild(el('p', 'pf-legend', 'More (+) or less (−) water than that zone’s usual storm. A dark outline marks a lean of 10% or more. Choose a zone for its past storms.'));
            if (state.selF) {
                var ck = cellKey(d), cz = state.selF.z, note = el('p', 'pf-cellnote'); note.setAttribute('role', 'status');
                note.textContent = cz + ' usually gets ' + state.guide.formula.areas[cz].usual_in.toFixed(2) + ' in of water on a storm day. ' + (ck ? 'On ' + state.guide.cells[ck].days + ' past days like this (' + rowName(ck).toLowerCase() + ') it averaged ' + spct(state.guide.cells[ck].areas[cz].pct) + '.' : 'Few past storms came from this direction.');
                ui.zones.appendChild(note);
            }
            return;
        }
        if (state.fmode !== 'blend' && cs.indexOf(state.fmode) < 0) state.fmode = 'blend';
        if (cs.length > 1) {
            var opts = [['blend', 'Blend of members', 'Weighted by how many members chose each pattern']].concat(cs.map(function (p) { return [p, 'Pattern ' + p, NAMES[+p]]; }));
            ui.zones.appendChild(chipRow('Show', opts, state.fmode, function (v) { state.fmode = v; renderZones(); }));
        }
        var single = cs.length === 1 ? cs[0] : state.fmode;
        ui.zones.appendChild(el('p', 'pf-maptitle', d.label + ': ' + (single === 'blend' ? 'blend of ' + (d.members > 1 ? 'members' : 'patterns') : 'Pattern ' + single + ' · ' + NAMES[+single]) + ' \u00B7 ' + w.label.toLowerCase() + ' (' + w.inches.toFixed(2) + ' in)'));
        ui.zones.appendChild(mapView({
            sel: 'selF',
            value: function (z) { return forecastValue(d, single === 'blend' ? 'blend' : single, z); },
            onPick: function (z) { var pp = single === 'blend' ? +cs[0] : +single; state.selF = state.selF && state.selF.z === z ? null : { z: z, p: pp }; renderZones(); }
        }));
        ui.zones.appendChild(scaleLegend());
        ui.zones.appendChild(el('p', 'pf-legend', 'More (+) or less (−) water than that zone’s usual storm. A dark outline means the difference is unlikely to be chance. Choose a zone for its history.'));
        var pn = cellPanel('selF', renderZones);
        if (pn) ui.zones.appendChild(pn);
    }

    // ---- the reference table: average storms by wind direction and temperature, with the selected day's row marked
    function rowName(k) { var p = k.split('_'); return SIDE[p[0]] + ' wind, ' + (p[1] === 'cold' ? 'cold' : p[1] === 'mild' ? 'mild' : 'all'); }
    function renderGuide() {
        if (!ui.guide) return;
        ui.guide.textContent = '';
        var g = state.guide, d = state.left.length ? days()[state.day] : null, now = d && guided(d) && !wetness(d).dry ? cellKey(d) : null;
        ui.guide.appendChild(el('p', null, 'How each area’s share of the water changes with the wind near 18,000 ft (500 mb) and the temperature near 5,000 ft (850 mb), against its average storm. Cold means below ' + degC(g.cold_c) + ' at 850 mb.'));
        var t = el('table', 'pf-table pf-table--all'), h = el('tr'); h.appendChild(el('th', null, 'Storm'));
        ZONES.forEach(function (z) { var x = el('th', 'pf-colhead', z); x.scope = 'col'; h.appendChild(x); }); t.appendChild(h);
        Object.keys(g.cells).forEach(function (k) {
            var tr = el('tr', k === now ? 'pf-now' : null), n = el('th', 'pf-zone', rowName(k)); n.scope = 'row'; n.appendChild(el('small', null, g.cells[k].days + ' days' + (k === now ? ', like ' + d.label : ''))); tr.appendChild(n);
            ZONES.forEach(function (z) {
                var c = g.cells[k].areas[z], td = el('td', c.sig ? 'pf-sig' : null, spct(c.pct)); td.style.background = shade(c.pct); td.style.color = c.pct / SCALE > 0.75 ? '#fff' : '#1e293b';
                td.title = 'Likely range ' + spct(c.lo) + ' to ' + spct(c.hi); tr.appendChild(td);
            });
            t.appendChild(tr);
        });
        var wr = el('div', 'pf-tablewrap'); wr.tabIndex = 0; wr.setAttribute('role', 'region'); wr.setAttribute('aria-label', 'Storm guide table'); wr.appendChild(t); ui.guide.appendChild(wr);
        ui.guide.appendChild(el('p', 'pf-legend', g.storm_days.toLocaleString('en-US') + ' storm days, ' + g.first.slice(0, 4) + '–' + g.last.slice(0, 4) + '. A dark outline means the difference is unlikely to be chance and shows up in both halves of the record. These are averages: single storms vary a lot, and the call at the top can differ from its row because it also uses the exact temperature and wind speed. To adjust a forecast, apply them to a regional average, not to a model that already accounts for terrain.'));
    }

    // ---- the dropdown: every pattern, as a map or a table
    function renderMatrix() {
        ui.allbody.textContent = '';
        if (!state.zones) return;
        var cs = called(days()[state.day]), bar = el('div', 'ol-ctrl pf-allctrl');
        var vopts = [['map', 'Map'], ['table', 'Table']];
        bar.appendChild(chipRow('View', vopts, state.view, function (v) { if (v === 'map' && !state.basins) return; state.view = v; renderMatrix(); }));
        if (state.view === 'map' && state.basins) {
            bar.appendChild(chipRow('Pattern', NAMES.map(function (n, q) { return [q, String(q), n]; }), state.mapPat, function (q) { state.mapPat = q; if (state.selA) state.selA = { z: state.selA.z, p: q }; renderMatrix(); }));
        }
        ui.allbody.appendChild(bar);
        if (state.view === 'map' && state.basins) {
            var q = state.mapPat;
            ui.allbody.appendChild(el('p', 'pf-maptitle', 'Pattern ' + q + ': ' + NAMES[q]));
            ui.allbody.appendChild(mapView({
                sel: 'selA',
                value: function (z) { var r = state.zones.zones[z].patterns[q]; return { pct: r.shift_pct, sig: r.verdict !== 'average' }; },
                onPick: function (z) { state.selA = state.selA && state.selA.z === z ? null : { z: z, p: q }; renderMatrix(); }
            }));
        } else {
            var t = el('table', 'pf-table pf-table--all'), head = el('tr');
            head.appendChild(el('th', null, ''));
            for (var p = 0; p < NAMES.length; p++) {
                var th = el('th', 'pf-colhead' + (cs.indexOf(String(p)) >= 0 ? ' pf-colhead--on' : ''));
                var sw = el('span', 'pf-sw'); sw.style.background = COLORS[p];
                th.appendChild(sw); th.appendChild(document.createTextNode('Pattern ' + p)); th.appendChild(el('small', null, SHORT[p])); th.title = NAMES[p];
                head.appendChild(th);
            }
            t.appendChild(head);
            ZONES.forEach(function (z) {
                var info = state.zones.zones[z]; if (!info) return;
                var tr = el('tr'); tr.appendChild(el('th', 'pf-zone', z));
                info.patterns.forEach(function (r) { tr.appendChild(pill(r, info, z)); });
                t.appendChild(tr);
            });
            var wrap = el('div', 'pf-tablewrap'); wrap.appendChild(t);
            ui.allbody.appendChild(wrap);
        }
        ui.allbody.appendChild(scaleLegend());
        ui.allbody.appendChild(el('p', 'pf-legend', '2,111 storm days, Nov 15–Apr 30, 1992–2026. Click ' + (state.view === 'map' ? 'a zone' : 'a cell') + ' for its picture.'));
        var pm = cellPanel('selA', renderMatrix);
        if (pm) ui.allbody.appendChild(pm);
    }

    function get(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
    function load(base) {
        return Promise.all([get(base + 'pattern_forecast.json'), get(base + 'pattern_zones.json')]).then(function (r) { state.base = base; return r; });
    }
    function optional(attr) { var u = root.getAttribute(attr); return u ? get(u).catch(function () { return null; }) : Promise.resolve(null); }
    var remote = root.getAttribute('data-remote'), local = root.getAttribute('data-local');
    var extras = Promise.all([optional('data-basins'), optional('data-land'), optional('data-ski'), optional('data-guide')]);
    load(remote).catch(function () { return load(local); })
        .then(function (r) { return extras.then(function (x) { state.basins = x[0]; state.land = x[1]; state.ski = x[2]; state.guide = x[3]; if (!x[0]) state.view = 'table'; return r; }); })
        .then(function (r) { state.fc = r[0]; state.zones = r[1]; build(); },
              function () { root.appendChild(el('p', 'ol-fail', 'The forecast frames are not available right now.')); });
})();
