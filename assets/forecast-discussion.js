// NWS area forecast discussions (_includes/forecast-discussion.html), read from api.weather.gov in the browser when the section is opened.
// The forecasters' words are shown as written; only the aviation, marine, river and warning-list sections are left out.
(() => {
    const box = document.getElementById('afd');
    if (!box) return;
    const body = box.querySelector('.afd-body');
    const OFFICES = {
        SEW: { name: 'Seattle', covers: 'Western Washington, the Olympics and the west side of the Cascades.' },
        PQR: { name: 'Portland', covers: 'Southwest Washington, northwest Oregon and the Cascades near Mt. Hood.' },
    };
    const SKIP = /AVIATION|MARINE|HYDROLOGY|WATCHES|FIRE WEATHER|CLIMATE|BEACH|TIDES|EQUIPMENT/;
    const FRESH = 10 * 60e3, OLD_HOURS = 14;   // offices write at least two a day
    const saved = {};
    let office = 'SEW';

    const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
    const pageUrl = id => `https://forecast.weather.gov/product.php?site=${id}&issuedby=${id}&product=AFD&format=CI&version=1&glossary=1`;
    function link(id, text) {
        const a = make('a', text);
        a.href = pageUrl(id); a.target = '_blank'; a.rel = 'noopener noreferrer';
        return a;
    }

    // ".SHORT TERM /TODAY THROUGH FRIDAY/...text" up to "&&", "$$" or the next heading
    function sections(raw) {
        const found = [];
        const text = raw.replace(/\r/g, '');
        const heads = [...text.matchAll(/^\.([A-Z][^\n]*?)\.\.\.+/gm)];
        heads.forEach((h, i) => {
            const chunk = text.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined).split(/^\s*(?:&&|\$\$)\s*$/m)[0];
            const paragraphs = chunk.split(/\n\s*\n/)
                .map(p => p.trim().replace(/-[ \t]*\n[ \t]*(?=[a-z])/g, '-').replace(/[ \t]*\n[ \t]*(?![-*\u2022] )/g, ' '))
                .filter(p => p && !/^[\w/-]{1,8}$/.test(p));   // a forecaster's initials or number on a line of its own
            if (paragraphs.length && !SKIP.test(h[1])) found.push({ title: h[1], paragraphs });
        });
        return found;
    }

    // "SHORT TERM /TODAY THROUGH FRIDAY/" -> "Short term (today through Friday)"
    function tidy(title) {
        const t = title.toLowerCase().replace(/\s*\/\s*([^/]+?)\s*\/?\s*$/, ' ($1)')
            .replace(/\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/g, d => d[0].toUpperCase() + d.slice(1)).trim();
        return t[0].toUpperCase() + t.slice(1);
    }

    function show(id, product) {
        const issued = new Date(product.issuanceTime);
        const hours = (Date.now() - issued) / 36e5;
        const parts = sections(product.productText || '');
        if (!parts.length || Number.isNaN(hours)) throw new Error('unreadable discussion');
        const when = issued.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
        const out = [make('p', `${OFFICES[id].covers} Written ${when}.`, 'afd-meta')];
        if (hours > OLD_HOURS) out.push(make('p', `This discussion is ${Math.round(hours)} hours old, so a newer one may be missing.`, 'afd-old'));
        parts.forEach((part, i) => {
            const d = make('details', '', 'afd-part');
            d.open = i === 0;
            d.append(make('summary', tidy(part.title)), ...part.paragraphs.map(p => make('p', p)));
            out.push(d);
        });
        const foot = make('p', '', 'afd-meta');
        foot.append(`Written by the National Weather Service in ${OFFICES[id].name}. Aviation, marine and river sections are left out: `, link(id, 'read the full discussion'), '.');
        body.replaceChildren(...out, foot);
    }

    async function load() {
        const id = office;
        try {
            if (!saved[id] || Date.now() - saved[id].at > FRESH) {
                body.replaceChildren(make('p', `Loading the ${OFFICES[id].name} discussion\u2026`, 'afd-meta'));
                const r = await fetch(`https://api.weather.gov/products/types/AFD/locations/${id}/latest`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                saved[id] = { at: Date.now(), product: await r.json() };
            }
            if (id === office) show(id, saved[id].product);
        } catch (error) {
            console.warn('Forecast discussion:', error);
            delete saved[id];
            if (id !== office) return;
            const p = make('p', '', 'afd-old');
            p.append(`The ${OFFICES[id].name} discussion could not be loaded. `, link(id, 'Read it at weather.gov'), '.');
            body.replaceChildren(p);
        }
    }

    box.addEventListener('toggle', event => { if (event.target === box && box.open) load(); });
    box.querySelector('.mt-chips').addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        office = button.dataset.office;
        box.querySelectorAll('[data-office]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
        load();
    });
})();
