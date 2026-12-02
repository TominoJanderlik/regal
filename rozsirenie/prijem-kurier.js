// Regál – Príjem od kuriéra: zistí, ktorý kuriér priniesol ktorú zásielku (ak to Balíkovo posiela v údajoch),
// inak zoskupí zoznam podľa času. Ukáže počty a tlačidlá na zaškrtnutie. „Prijať“ a heslo robí používateľ.
(() => {
  if (window.top !== window || window.__regalPrijem) return;
  window.__regalPrijem = true;

  const KNOWN = /\b(JUDINY|JANGAM|KURTN7)\b/i;                 // kuriéri, ktorí sem chodia
  const NUM_RE = /\bSK[0-9A-Z]{12,24}\b/;
  const DATE_RE = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
  const GAP_MIN = 3;                                           // medzera medzi skupinami (minúty)
  const COURIER_KEY = /courier|kurier|kuri[eé]r|driver|vodic/i;
  let names = {};                                              // číslo kuriéra → meno, ktoré si zadal (len v tomto počítači)
  chrome.storage.local.get('courierNames').then((r) => { names = r.courierNames || {}; dirty = true; }).catch(() => {});
  const PERSONAL = /name|meno|adres|address|street|ulica|city|mesto|zip|psc|phone|tel|mail|note|pozn|recipient|prijemc|sender|odosiel|contact|kontakt|iban|account/i;
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').toUpperCase().replace(/[\s\-_.]/g, '');
  const VERSION = chrome.runtime.getManifest().version;

  // ---------------------------------------------------------------- údaje zo servera (od sondy)
  const responses = [];   // { url, data, at }
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__regalSonda) return;
    responses.push({ url: e.data.url, data: e.data.data, at: Date.now() });
    if (responses.length > 40) responses.shift();
    dirty = true;
  });

  const onPage = () => /accept-shipment/i.test(location.pathname) || document.documentElement.dataset.regalPrijemTest === '1';

  /** Riadky tabuľky: { number, checkbox, row, time } */
  function rows() {
    const out = [];
    const seen = new Set();
    for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
      if (cb.closest('#regal-prijem-host, nav, aside, [role="dialog"]')) continue;
      // riadok = najvyšší obal okolo políčka, v ktorom je práve jedno číslo zásielky
      let best = null, num = null;
      for (let el = cb.parentElement, k = 0; el && k < 10; el = el.parentElement, k++) {
        const nums = [...new Set(text(el).match(new RegExp(NUM_RE.source, 'g')) || [])];
        if (nums.length > 1) break;
        if (nums.length === 1) { best = el; num = nums[0]; }
      }
      if (!best || seen.has(num)) continue;
      seen.add(num);
      const d = text(best).match(DATE_RE);
      const time = d ? new Date(+d[3], +d[2] - 1, +d[1], +d[4], +d[5], +(d[6] || 0)).getTime() : null;
      out.push({ number: num, checkbox: cb, row: best, time });
    }
    return out;
  }

  /** Prejde JSON a zavolá fn(obj, path) pre každý objekt. */
  function walk(v, fn, path = '$', depth = 0) {
    if (depth > 9 || v == null) return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, fn, `${path}[]`, depth + 1)); return; }
    if (typeof v === 'object') { fn(v, path); for (const [k, x] of Object.entries(v)) walk(x, fn, `${path}.${k}`, depth + 1); }
  }
  /** Plochý zoznam [kľúč, hodnota] (do hĺbky 2) – len jednoduché hodnoty. */
  function flat(obj, prefix = '', depth = 0, out = []) {
    for (const [k, v] of Object.entries(obj || {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v != null && typeof v === 'object' && !Array.isArray(v) && depth < 2) flat(v, key, depth + 1, out);
      else if (v == null || ['string', 'number', 'boolean'].includes(typeof v)) out.push([key, v]);
    }
    return out;
  }

  /** Hľadá kuriéra pri zásielkach v zachytených údajoch. */
  function analyze(list) {
    const numbers = new Set(list.map((r) => r.number));
    const parcelObj = new Map();     // číslo → objekt zo servera
    const courierIds = new Map();    // hodnota (id) → kód kuriéra (z objektov, kde je JUDINY / JANGAM / KURTN7)
    const sources = new Set();
    for (const r of responses) {
      walk(r.data, (o) => {
        const vals = Object.values(o).filter((v) => typeof v === 'string' || typeof v === 'number');
        const num = vals.map(norm).find((v) => numbers.has(v));
        if (num && !parcelObj.has(num)) { parcelObj.set(num, o); sources.add(pathOf(r.url)); }
        const code = vals.map(String).find((v) => KNOWN.test(v));
        if (code && !num) {
          const c = code.match(KNOWN)[1].toUpperCase();
          for (const v of vals) if (String(v) !== code && String(v).length >= 3) courierIds.set(String(v), c);
          courierIds.set(code, c);
        }
      });
    }
    // pole, ktoré pri zásielkach nesie kuriéra (priamo kód alebo id zo zoznamu kuriérov)
    const score = new Map();
    for (const o of parcelObj.values()) {
      for (const [k, v] of flat(o)) {
        if (v == null) continue;
        const s = String(v);
        const code = KNOWN.test(s) ? s.match(KNOWN)[1].toUpperCase() : courierIds.get(s);
        if (code) score.set(k, (score.get(k) || 0) + 1);
      }
    }
    let field = [...score.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    // inak pole s kuriérom podľa názvu (na Balíkove „tourCourier“ = číslo kuriéra)
    if (!field && parcelObj.size) {
      const byName = new Map();
      for (const o of parcelObj.values()) for (const [k, v] of flat(o)) if (COURIER_KEY.test(k) && v != null && v !== '' && typeof v !== 'boolean') byName.set(k, (byName.get(k) || 0) + 1);
      field = [...byName.entries()].filter(([, c]) => c >= parcelObj.size / 2).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    }
    const courierOf = new Map();     // číslo zásielky → { key, label }
    if (field) {
      for (const [n, o] of parcelObj) {
        const v = flat(o).find(([k]) => k === field)?.[1];
        if (v == null || v === '') continue;
        const s = String(v);
        const code = KNOWN.test(s) ? s.match(KNOWN)[1].toUpperCase() : courierIds.get(s) || names[s] || null;
        courierOf.set(n, { key: s, label: code || `kuriér č. ${s}`, named: Boolean(code) });
      }
    }
    return { parcelObj, courierIds, field, courierOf, sources };
  }
  const pathOf = (u) => { try { return new URL(u, location.href).pathname; } catch { return String(u).split('?')[0]; } };

  /** Skupiny podľa času (medzera > GAP_MIN minút = nová skupina). */
  function timeGroups(list) {
    const withT = list.filter((r) => r.time != null).sort((a, b) => a.time - b.time);
    const groups = [];
    for (const r of withT) {
      const g = groups[groups.length - 1];
      if (g && r.time - g.to <= GAP_MIN * 60000) { g.items.push(r); g.to = r.time; } else groups.push({ from: r.time, to: r.time, items: [r] });
    }
    return groups;
  }
  const hm = (t) => new Date(t).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });

  // ---------------------------------------------------------------- správa pre Clauda (bez osobných údajov)
  function report(list, a) {
    const lines = [`Regál sonda ${VERSION} · ${new Date().toLocaleString('sk-SK')} · ${location.pathname}`];
    lines.push(`Riadky v tabuľke: ${list.length} · zachytené odpovede servera: ${responses.length}`);
    lines.push(`Adresy: ${[...new Set(responses.map((r) => pathOf(r.url)))].slice(0, 15).join(', ') || '—'}`);
    lines.push(`Zásielky nájdené v údajoch: ${a.parcelObj.size}/${list.length}${a.sources.size ? ` (z ${[...a.sources].join(', ')})` : ''}`);
    lines.push(`Kuriér: ${a.field ? `nájdený v poli „${a.field}“ (${[...new Set([...a.courierOf.values()].map((c) => `${c.key}=${c.label}`))].join(', ')})` : 'nenájdený'}`);
    lines.push(`Id kuriérov zo zoznamu: ${a.courierIds.size ? [...new Set(a.courierIds.values())].join(', ') : '—'}`);
    for (const r of responses) {
      walk(r.data, (x) => {
        const vals = Object.values(x).filter((v) => typeof v === 'string' || typeof v === 'number');
        if (vals.some((v) => KNOWN.test(String(v))) && lines.length < 200) {
          lines.push(`Kuriér v ${pathOf(r.url)}: ${flat(x).map(([k, v]) => `${k}=${PERSONAL.test(k) && !/code|kod/i.test(k) ? '•••' : String(v).slice(0, 30)}`).join(', ')}`);
        }
      });
    }
    const o = a.parcelObj.values().next().value;
    if (o) {
      lines.push('Polia zásielky (ukážka, osobné údaje skryté):');
      for (const [k, v] of flat(o)) {
        const masked = PERSONAL.test(k) ? '•••' : v == null ? 'null' : String(v).slice(0, 40);
        lines.push(`  ${k}: ${typeof v} = ${masked}`);
      }
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- panel
  const host = document.createElement('div');
  host.id = 'regal-prijem-host';
  host.style.cssText = 'all: initial; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483645;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, sans-serif; }
    .card { width: 460px; max-width: calc(100vw - 32px); background: #fff; color: #16203A; border-radius: 14px; box-shadow: 0 12px 34px -10px rgba(10,16,32,.45), 0 0 0 1px rgba(22,32,58,.12); overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: #16203A; color: #fff; font-size: 13px; cursor: pointer; }
    .head b { font-size: 13px; } .head span { flex: 1; opacity: .85; } .head span[data-sum] { flex: 0 0 auto; white-space: nowrap; }
    .body { padding: 10px 12px; display: grid; gap: 8px; max-height: 60vh; overflow: auto; }
    .mini .body { display: none; }
    .g { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 9px; background: #EEF1F4; }
    .g .t { flex: 1; font-size: 14px; } .g .t b { font-size: 15px; }
    .g .n { font: 800 18px ui-monospace, Consolas, monospace; min-width: 2ch; text-align: right; }
    .btn { all: unset; box-sizing: border-box; cursor: pointer; padding: 6px 10px; border-radius: 8px; font-size: 13px; font-weight: 600; border: 1.5px solid #C3CBD6; }
    .btn.primary { background: #1F4FD8; border-color: #1F4FD8; color: #fff; }
    .note { font-size: 12.5px; color: #4B5670; line-height: 1.4; }
    .ok { color: #17845F; font-weight: 600; } .warn { color: #9A5B00; font-weight: 600; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .link { cursor: pointer; font-size: 12px; color: #1F4FD8; font-weight: 600; text-decoration: underline; }
  </style>
  <div class="card">
    <div class="head" data-toggle><b>Regál</b><span>príjem od kuriéra</span><span data-sum style="flex:0"></span></div>
    <div class="body" data-body></div>
  </div>`;
  const card = root.querySelector('.card');
  const body = root.querySelector('[data-body]');
  const sum = root.querySelector('[data-sum]');
  root.querySelector('[data-toggle]').addEventListener('click', () => card.classList.toggle('mini'));

  let dirty = true, lastKey = '', last = { list: [], a: null };
  const COLORS = { JUDINY: '#1F4FD8', JANGAM: '#17845F', KURTN7: '#B0570B' };
  const PALETTE = ['#7B3FCF', '#C62F2F', '#0E7C86', '#9A5B00'];
  const colorOf = (c, i) => COLORS[c?.label] || PALETTE[i % PALETTE.length];

  function tick(force = false) {
    if (!onPage()) { if (host.isConnected) host.remove(); return; }
    const list = rows();
    const a = analyze(list);
    const key = `${list.map((r) => `${r.number}:${r.checkbox.checked ? 1 : 0}`).join(',')}|${responses.length}|${a.field}`;
    if (!force && !dirty && key === lastKey) return;
    dirty = false; lastKey = key; last = { list, a };
    if (!host.isConnected) document.documentElement.append(host);
    // farebné označenie riadkov podľa kuriéra
    const keys = [...new Set([...a.courierOf.values()].map((c) => c.key))];
    for (const r of list) {
      const c = a.courierOf.get(r.number);
      r.row.style.boxShadow = c ? `inset 5px 0 0 ${colorOf(c, keys.indexOf(c.key))}` : '';
      r.row.title = c ? `Kuriér: ${c.label}` : '';
    }
    const checked = list.filter((r) => r.checkbox.checked).length;
    sum.textContent = list.length ? `zaškrtnuté ${checked} z ${list.length}` : '';
    let groupsHtml = '';
    let groups = [];
    if (a.field && a.courierOf.size) {
      const by = new Map();
      for (const r of list) {
        const c = a.courierOf.get(r.number) || { key: '?', label: 'neznámy', named: true };
        if (!by.has(c.key)) by.set(c.key, { c, items: [] });
        by.get(c.key).items.push(r);
      }
      groups = [...by.values()].map(({ c, items }) => ({
        label: `<b style="color:${colorOf(c, keys.indexOf(c.key))}">${esc(c.label)}</b>${c.key !== '?' ? ` <span class="link" data-name="${esc(c.key)}" title="Zadať / zmeniť meno kuriéra">${c.named ? 'zmeniť' : 'pomenovať'}</span>` : ''}`,
        items,
      }));
      const unnamed = [...a.courierOf.values()].some((c) => !c.named);
      groupsHtml = `<div class="note ok">Kuriér je v údajoch Balíkova ✓ – riadky sú farebne označené.</div>
        ${unnamed ? '<div class="note">Pri čísle kuriéra klikni <b>pomenovať</b> a napíš meno (napr. JUDINY) – zapamätá sa. Alebo klikni Prijať → Zrušiť, rozšírenie si mená skúsi zistiť zo zoznamu kuriérov.</div>' : ''}`;
    } else {
      groups = timeGroups(list).map((g) => ({ label: `<b>${hm(g.from)}${g.to !== g.from ? `–${hm(g.to)}` : ''}</b>`, items: g.items }));
      groupsHtml = `<div class="note">${responses.length ? 'Kuriér v zachytených údajoch Balíkova zatiaľ nie je' : 'Zatiaľ som nezachytil údaje zo servera'} – skupiny sú podľa času (medzera viac ako ${GAP_MIN} min = iný kuriér).</div>`;
    }
    body.innerHTML = `${groupsHtml}
      ${groups.map((g, i) => `<div class="g"><span class="t">${g.label} · ${g.items.length} ${g.items.length === 1 ? 'balík' : g.items.length < 5 ? 'balíky' : 'balíkov'}</span>
        <span class="n">${g.items.filter((r) => r.checkbox.checked).length}/${g.items.length}</span>
        <span class="btn primary" data-check="${i}">Zaškrtnúť</span><span class="btn" data-uncheck="${i}">Zrušiť</span></div>`).join('') || '<div class="note">V zozname nie sú žiadne zásielky.</div>'}
      <div class="note">Potom klikni <b>Prijať</b>, vyber kuriéra a zadaj jeho heslo.</div>
      <div class="row"><span class="btn" data-copy>Skopírovať správu pre Clauda</span></div>`;
    body.querySelectorAll('[data-name]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.name;
      const v = prompt(`Ako sa volá kuriér č. ${id}? (napr. JUDINY, JANGAM, KURTN7)`, names[id] || '');
      if (v == null) return;
      const n = v.trim().toUpperCase().slice(0, 20);
      if (n) names[id] = n; else delete names[id];
      chrome.storage.local.set({ courierNames: names }).catch(() => {});
      tick(true);
    }));
    body.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', () => setGroup(groups[+b.dataset.check], true)));
    body.querySelectorAll('[data-uncheck]').forEach((b) => b.addEventListener('click', () => setGroup(groups[+b.dataset.uncheck], false)));
    body.querySelector('[data-copy]').addEventListener('click', async (e) => {
      const t = report(last.list, last.a);
      try { await navigator.clipboard.writeText(t); e.currentTarget.textContent = 'Skopírované ✓ – vlož to Claudovi'; }
      catch { prompt('Skopíruj tento text (Ctrl+C):', t); }
    });
  }
  function setGroup(g, on) {
    if (!g) return;
    for (const r of g.items) if (r.checkbox.checked !== on) r.checkbox.click();
    setTimeout(() => tick(true), 200);
  }
  setInterval(() => tick(), 1200);
  setTimeout(() => tick(true), 500);
})();
