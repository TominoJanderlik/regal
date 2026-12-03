// Regál – Príjem od kuriéra: zistí, ktorý kuriér priniesol ktorú zásielku (ak to Balíkovo posiela v údajoch),
// inak zoskupí zoznam podľa času. Ukáže počty a tlačidlá na zaškrtnutie. „Prijať“ a heslo robí používateľ.
// Zoznam na Balíkove drží v stránke iba riadky, ktoré vidno – pri zaškrtávaní sa preto zoznam sám posunie.
(() => {
  if (window.top !== window || window.__regalPrijem) return;
  window.__regalPrijem = true;

  const KNOWN = /\b(JUDINY|JANGAM|KURTN7)\b/i;                 // kuriéri, ktorí sem chodia
  const DATE_RE = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
  const GAP_MIN = 3;                                           // medzera medzi skupinami (minúty)
  const STEP_MS = 160;                                         // čakanie po posunutí zoznamu
  const COURIER_KEY = /courier|kurier|kuri[eé]r|driver|vodic/i;
  let names = {};                                              // číslo kuriéra → meno, ktoré si zadal (len v tomto počítači)
  let noneName = 'JUDINY';                                     // kto nosí zásielky bez skenu (kuriér v údajoch nie je)
  chrome.storage.local.get(['courierNames', 'noCourierName']).then((r) => {
    names = r.courierNames || {};
    if (typeof r.noCourierName === 'string') noneName = r.noCourierName;
    dirty = true;
  }).catch(() => {});
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').toUpperCase().replace(/[\s\-_.]/g, '');
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  /** Číslo zásielky: SK…, JJD…, čisto číselné a pod. – veľké písmená a číslice, aspoň 6 číslic. */
  const isTrack = (t) => t.length >= 10 && t.length <= 35 && /^[A-Z0-9]+$/.test(t) && (/^SK\d/.test(t) || (t.match(/\d/g) || []).length >= 6);
  const numbersIn = (s) => [...new Set((String(s).match(/[A-Za-z0-9]+/g) || []).filter(isTrack))];

  // ---------------------------------------------------------------- údaje zo servera (od sondy)
  const responses = [];   // { url, data, at }
  const seenIds = new Set();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__regalSonda) return;
    if (e.data.id != null) { if (seenIds.has(e.data.id)) return; seenIds.add(e.data.id); }
    responses.push({ url: e.data.url, data: e.data.data, at: Date.now() });
    if (responses.length > 40) responses.shift();
    dirty = true;
  });
  // aj to, čo stránka načítala skôr, než sa rozšírenie spustilo
  try { window.postMessage({ __regalSondaReplay: true }, location.origin); } catch { /* nevadí */ }

  const onPage = () => /accept-shipment/i.test(location.pathname) || document.documentElement.dataset.regalPrijemTest === '1';

  /** Riadky, ktoré sú práve v stránke: { number, checkbox, row, time } */
  function rows() {
    const out = [];
    const seen = new Set();
    for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
      if (cb.closest('#regal-prijem-host, nav, aside, [role="dialog"]')) continue;
      // riadok = najvyšší obal okolo políčka, v ktorom je práve jedno číslo zásielky
      let best = null, num = null;
      for (let el = cb.parentElement, k = 0; el && k < 10; el = el.parentElement, k++) {
        const nums = numbersIn(text(el));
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
  function walkArrays(v, fn, depth = 0) {
    if (depth > 6 || v == null || typeof v !== 'object') return;
    if (Array.isArray(v)) { fn(v); v.slice(0, 5).forEach((x) => walkArrays(x, fn, depth + 1)); return; }
    for (const x of Object.values(v)) walkArrays(x, fn, depth + 1);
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

  /** Celý zoznam zásielok zo servera (aj riadky, ktoré stránka práve neukazuje). */
  function serverList(domNums) {
    if (!domNums.size) return null;
    for (let i = responses.length - 1; i >= 0; i--) {
      let best = null;
      walkArrays(responses[i].data, (arr) => {
        let key = null, hits = 0;
        for (const o of arr) {
          if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
          for (const [k, v] of Object.entries(o)) {
            if ((typeof v === 'string' || typeof v === 'number') && domNums.has(norm(v))) { hits++; key = key || k; break; }
          }
        }
        if (hits && (!best || hits > best.hits)) best = { arr, key, hits };
      });
      if (best && best.hits >= Math.ceil(domNums.size * 0.8)) {
        const items = new Map();
        for (const o of best.arr) {
          const v = o && typeof o === 'object' ? o[best.key] : null;
          if (v != null && v !== '') items.set(norm(v), o);
        }
        return items;
      }
    }
    return null;
  }
  function objTime(o) {
    const f = flat(o);
    const pick = f.find(([k, v]) => /tourdate/i.test(k) && v) || f.find(([k, v]) => /date|datum|time/i.test(k) && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v));
    const t = pick ? new Date(pick[1]).getTime() : NaN;
    return Number.isFinite(t) ? Math.floor(t / 1000) * 1000 : null;
  }

  /** Hľadá kuriéra pri zásielkach v zachytených údajoch. */
  function analyze(numbers) {
    const parcelObj = new Map();     // číslo → objekt zo servera
    const courierIds = new Map();    // hodnota (id) → kód kuriéra (z objektov, kde je JUDINY / JANGAM / KURTN7)
    for (const r of responses) {
      walk(r.data, (o) => {
        const vals = Object.values(o).filter((v) => typeof v === 'string' || typeof v === 'number');
        const num = vals.map(norm).find((v) => numbers.has(v));
        if (num && !parcelObj.has(num)) parcelObj.set(num, o);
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
        const code = KNOWN.test(s) ? s.match(KNOWN)[1].toUpperCase() : courierIds.get(s) || (COURIER_KEY.test(k) ? names[s] : null);
        if (code) score.set(k, (score.get(k) || 0) + 1);
      }
    }
    let field = [...score.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    // inak pole s kuriérom podľa názvu (na Balíkove „tourCourier“ = číslo kuriéra) – stačí, keď ho má
    // aspoň jedna zásielka (ráno býva väčšina bez skenu a kuriér je len pri naskenovaných)
    if (!field && parcelObj.size) {
      const byName = new Map();
      for (const o of parcelObj.values()) for (const [k, v] of flat(o)) if (COURIER_KEY.test(k) && v != null && v !== '' && typeof v !== 'boolean') byName.set(k, (byName.get(k) || 0) + 1);
      field = [...byName.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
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
    return { parcelObj, field, courierOf };
  }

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

  // ---------------------------------------------------------------- všetky zásielky v zozname (aj tie mimo obrazovky)
  let known = new Map();       // číslo → { number, time, checked }
  let fromServer = false;      // zoznam máme celý zo servera
  /** Políčko so zoznamom, ktoré sa posúva (ak zoznam nie je celý naraz v stránke). */
  function scroller(el) {
    for (let p = el?.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (/(auto|scroll|overlay)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 4) return p;
    }
    return null;
  }
  function note(r) {
    const e = known.get(r.number) || { number: r.number, time: null, checked: false };
    if (r.time != null) e.time = r.time;
    e.checked = r.checkbox.checked;
    known.set(r.number, e);
  }
  function refresh(list) {
    const domNums = new Set(list.map((r) => r.number));
    const items = serverList(domNums);
    fromServer = Boolean(items);
    if (items) {
      const next = new Map();
      for (const [n, o] of items) {
        const prev = known.get(n);
        next.set(n, { number: n, time: prev?.time ?? objTime(o), checked: prev?.checked ?? false });
      }
      known = next;
    } else if (!list.length || !scroller(list[0].row)) {
      known = new Map();         // celý zoznam je v stránke
    }
    list.forEach(note);
  }

  /** Posúva zoznam zhora nadol a na každom mieste zavolá visit(); potom ho vráti, kde bol. */
  async function sweep(visit) {
    const first = rows()[0];
    const sc = first ? scroller(first.row) : null;
    if (!sc) { await visit(); return; }
    const start = sc.scrollTop;
    sc.scrollTop = 0; await sleep(STEP_MS);
    for (let i = 0; i < 400; i++) {
      await visit();
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) break;
      const before = sc.scrollTop;
      sc.scrollTop = before + Math.max(30, Math.floor(sc.clientHeight * 0.6));
      await sleep(STEP_MS);
      if (sc.scrollTop <= before) break;
    }
    await visit();
    sc.scrollTop = start; await sleep(STEP_MS);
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
    .busy .btn { opacity: .45; pointer-events: none; }
    .note { font-size: 12.5px; color: #4B5670; line-height: 1.4; }
    .ok { color: #17845F; font-weight: 600; } .warn { color: #9A5B00; font-weight: 600; }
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

  let dirty = true, lastKey = '', busy = false, groups = [];
  const COLORS = { JUDINY: '#1F4FD8', JANGAM: '#17845F', KURTN7: '#B0570B' };
  const PALETTE = ['#7B3FCF', '#C62F2F', '#0E7C86', '#9A5B00'];
  const colorOf = (c, i) => COLORS[c?.label] || (i >= 0 ? PALETTE[i % PALETTE.length] : '#5A6478');
  const NONE_KEY = '\u0000bez-skenu';
  const NONE_ROW = '#A0A8B8';                                  // sivý pásik pri zásielkach bez skenu
  const noneLabel = () => noneName || 'bez kuriéra';
  /** Kuriér zásielky: z údajov, inak (keď máme celý zoznam zo servera) „bez skenu“ pod zvoleným menom. */
  const courierFor = (a, n) => a.courierOf.get(n) || (fromServer ? { key: NONE_KEY, label: noneLabel(), named: true, none: true } : null);
  const plural = (n) => (n === 1 ? 'balík' : n > 1 && n < 5 ? 'balíky' : 'balíkov');

  /** Skupiny zo všetkých známych zásielok (podľa kuriéra, inak podľa času). */
  function makeGroups(a) {
    const all = [...known.values()];
    const keys = [...new Set([...a.courierOf.values()].map((c) => c.key))];
    if (fromServer || (a.field && a.courierOf.size)) {
      const by = new Map();
      for (const r of all) {
        const c = courierFor(a, r.number) || { key: '?', label: 'neznámy', named: true };
        // zásielky bez skenu idú do skupiny kuriéra s rovnakým menom (napr. JUDINY)
        const gk = c.none ? ([...by.keys()].find((k) => by.get(k).c.label === c.label && !by.get(k).c.none)
          || [...a.courierOf.values()].find((x) => x.label === c.label)?.key || c.key) : c.key;
        if (!by.has(gk)) by.set(gk, { c: gk === c.key ? c : [...a.courierOf.values()].find((x) => x.key === gk), items: [], none: 0 });
        const g = by.get(gk);
        if (g.c.none && !c.none) g.c = c;
        g.items.push(r);
        if (c.none) g.none++;
      }
      return [...by.values()].map(({ c, items, none }) => {
        const color = colorOf(c, keys.indexOf(c.key));
        const nameLink = c.none
          ? ` <span class="link" data-none title="Pod akým menom dávať zásielky bez skenu">zmeniť</span>`
          : c.key !== '?' ? ` <span class="link" data-name="${esc(c.key)}" title="Zadať / zmeniť meno kuriéra">${c.named ? 'zmeniť' : 'pomenovať'}</span>` : '';
        const extra = c.none ? ' · bez skenu' : none ? ` · <span class="link" data-none title="Pod akým menom dávať zásielky bez skenu">${none} bez skenu</span>` : '';
        return { id: `c:${c.key}`, items, label: `<b style="color:${color}">${esc(c.label)}</b>${nameLink}`, extra };
      });
    }
    const out = timeGroups(all).map((g) => ({ id: `t:${g.items[0].number}`, items: g.items, label: `<b>${hm(g.from)}${g.to !== g.from ? `–${hm(g.to)}` : ''}</b>`, extra: '' }));
    const noTime = all.filter((r) => r.time == null);
    if (noTime.length) out.push({ id: 't:?', items: noTime, label: '<b>bez času</b>', extra: '' });
    return out;
  }

  function tick(force = false) {
    if (busy) return;
    if (!onPage()) { if (host.isConnected) host.remove(); known = new Map(); return; }
    const list = rows();
    refresh(list);
    const a = analyze(new Set(known.keys()));
    // farebné označenie riadkov podľa kuriéra (riadky, ktoré sú práve v stránke)
    const keys = [...new Set([...a.courierOf.values()].map((c) => c.key))];
    for (const r of list) {
      const c = courierFor(a, r.number);
      const shadow = c ? `inset 5px 0 0 ${c.none ? NONE_ROW : colorOf(c, keys.indexOf(c.key))}` : '';
      if (r.row.style.boxShadow !== shadow) r.row.style.boxShadow = shadow;
      r.row.title = c ? `Kuriér: ${c.label}${c.none ? ' (bez skenu v Balíkove)' : ''}` : '';
    }
    const key = `${[...known.values()].map((r) => `${r.number}:${r.checked ? 1 : 0}:${r.time}`).join(',')}|${responses.length}|${a.field}|${fromServer}|${noneName}|${JSON.stringify(names)}`;
    if (!force && !dirty && key === lastKey) return;
    dirty = false; lastKey = key;
    if (!host.isConnected) document.documentElement.append(host);
    const all = [...known.values()];
    const checked = all.filter((r) => r.checked).length;
    sum.textContent = all.length ? `zaškrtnuté ${checked} z ${all.length}` : '';
    groups = makeGroups(a);
    let head;
    const noneCount = fromServer ? all.filter((r) => !a.courierOf.has(r.number)).length : 0;
    const noneNote = noneCount ? `<div class="note">Zásielky bez skenu (kuriér pri nich v Balíkove nie je) dávam pod <b>${esc(noneLabel())}</b> – v zozname majú <b>sivý pásik</b>, naskenované majú farbu kuriéra.</div>` : '';
    if (a.field && a.courierOf.size) {
      const unnamed = [...a.courierOf.values()].some((c) => !c.named);
      head = `<div class="note ok">Kuriér je v údajoch Balíkova ✓ – riadky sú farebne označené.</div>${noneNote}
        ${unnamed ? '<div class="note">Pri čísle kuriéra klikni <b>pomenovať</b> a napíš meno (napr. JUDINY) – zapamätá sa. Alebo klikni Prijať → Zrušiť, rozšírenie si mená skúsi zistiť zo zoznamu kuriérov.</div>' : ''}`;
    } else if (fromServer) {
      head = noneNote;
    } else {
      head = `<div class="note">Zoznam zo servera som nezachytil – skús vľavo v menu znova kliknúť na <b>Príjem od kuriéra</b>. Zatiaľ sú skupiny podľa času (medzera viac ako ${GAP_MIN} min = iný kuriér).</div>`;
    }
    body.innerHTML = `${head}
      ${groups.map((g, i) => `<div class="g"><span class="t">${g.label} · ${g.items.length} ${plural(g.items.length)}${g.extra}</span>
        <span class="n">${g.items.filter((r) => r.checked).length}/${g.items.length}</span>
        <span class="btn primary" data-check="${i}">Zaškrtnúť</span><span class="btn" data-uncheck="${i}">Zrušiť</span></div>`).join('') || '<div class="note">V zozname nie sú žiadne zásielky.</div>'}
      <div class="note" data-status>Potom klikni <b>Prijať</b>, vyber kuriéra a zadaj jeho heslo.</div>`;
    body.querySelectorAll('[data-name]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.name;
      const v = prompt(`Ako sa volá kuriér č. ${id}? (napr. JUDINY, JANGAM, KURTN7)`, names[id] || '');
      if (v == null) return;
      const n = v.trim().toUpperCase().slice(0, 20);
      if (n) names[id] = n; else delete names[id];
      chrome.storage.local.set({ courierNames: names }).catch(() => {});
      tick(true);
    }));
    body.querySelectorAll('[data-none]').forEach((b) => b.addEventListener('click', () => {
      const v = prompt('Pod akým menom dávať zásielky bez skenu (kuriér pri nich v Balíkove nie je)?', noneName);
      if (v == null) return;
      noneName = v.trim().toUpperCase().slice(0, 20);
      chrome.storage.local.set({ noCourierName: noneName }).catch(() => {});
      tick(true);
    }));
    body.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', () => setGroup(groups[+b.dataset.check], true)));
    body.querySelectorAll('[data-uncheck]').forEach((b) => b.addEventListener('click', () => setGroup(groups[+b.dataset.uncheck], false)));
  }

  /** Zaškrtne / zruší celú skupinu – aj riadky, ku ktorým treba v zozname posunúť. */
  async function setGroup(g, on) {
    if (!g || busy) return;
    busy = true;
    card.classList.add('busy');
    const st = body.querySelector('[data-status]');
    if (st) st.innerHTML = '<span class="warn">Zaškrtávam… zoznam sa sám posúva, chvíľu počkaj.</span>';
    try {
      let target = new Set(g.items.map((r) => r.number));
      if (!fromServer) {
        // bez zoznamu zo servera najprv prejdem celý zoznam, aby som poznal všetky riadky a ich čas
        const before = known;
        known = new Map();
        await sweep(async () => rows().forEach(note));
        if (!known.size) known = before;
        const a = analyze(new Set(known.keys()));
        const ng = makeGroups(a).find((x) => x.id === g.id) || makeGroups(a).find((x) => x.items.some((r) => target.has(r.number)));
        if (ng) target = new Set(ng.items.map((r) => r.number));
      }
      const clicked = new Set();
      await sweep(async () => {
        for (let k = 0; k < 100; k++) {
          const r = rows().find((x) => target.has(x.number) && x.checkbox.checked !== on && !clicked.has(x.number));
          if (!r) break;
          clicked.add(r.number);
          r.checkbox.click();
          await sleep(20);
        }
        rows().forEach(note);
      });
      // zásielky, ku ktorým sa nedalo dostať, ostanú, ako boli
    } finally {
      busy = false;
      card.classList.remove('busy');
      dirty = true;
      tick(true);
    }
  }
  setInterval(() => tick(), 1200);
  setTimeout(() => tick(true), 500);
})();
