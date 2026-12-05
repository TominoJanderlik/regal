// Regál – denný prehľad (len pre prevádzku): príjmy od kuriérov, výdaje (SPS / Packeta) s hotovosťou, podania.
// Záznamy zapisuje rozšírenie Regál na Balíkove a Packete do tabuľky regal_events.
import { rest, request, ApiError } from './api.js';
import { getSession } from './auth.js';

const $ = (s) => document.querySelector(s);
if (new URLSearchParams(location.search).has('embed')) document.documentElement.classList.add('embed');
const main = $('[data-main]');
const dayInput = $('[data-day]');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (t) => new Date(t).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
const money = (v) => `${Number(v || 0).toFixed(2).replace('.', ',')} €`;
const fmtNum = (n) => (/^SK[0-9A-Z]{14,}$/.test(n) ? `${n.slice(0, 6)} ${n.slice(6, 12)} ${n.slice(12)}`
  : /^Z\d{10}$/.test(n) ? `Z ${n.slice(1, 4)} ${n.slice(4, 8)} ${n.slice(8)}` : n);
const plural = (n, one, few, many) => (n === 1 ? one : n > 1 && n < 5 ? few : many);
const place = (r) => (!r ? '' : r.location === 'shelf' ? (r.sector || 'polica') : r.location === 'table' ? `Stôl${r.slot ? ` č. ${r.slot}` : ''}`
  : r.location === 'front' ? `Pred stolom${r.slot ? ` č. ${r.slot}` : ''}` : r.location === 'allegro' ? 'Allegro' : r.location);

function dayFromUrl() {
  const q = new URLSearchParams(location.search).get('d');
  return q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : isoDay(new Date());
}
function setDay(d) {
  const url = new URL(location.href);
  if (d === isoDay(new Date())) url.searchParams.delete('d'); else url.searchParams.set('d', d);
  history.replaceState(null, '', url);
  dayInput.value = d;
  load(d);
}
function shift(d, by) {
  const [y, m, dd] = d.split('-').map(Number);
  return isoDay(new Date(y, m - 1, dd + by));
}

/** Riadky z tabuľky pre zoznam čísel (po 60 – krátka adresa). */
async function byNumbers(table, cols, numbers) {
  const out = new Map();
  const list = [...new Set(numbers)].filter((n) => /^[A-Z0-9]{5,40}$/.test(n));
  for (let i = 0; i < list.length; i += 60) {
    const rows = await rest.select(table, `select=${cols}&tracking_number=in.(${list.slice(i, i + 60).join(',')})`);
    for (const r of rows || []) out.set(r.tracking_number, r);
  }
  return out;
}

// ---------------------------------------------------------------- hotovosť SPS od posledného výberu
// SPS si hotovosť vyberá nepravidelne (napr. nad 1000 € alebo náhodne). Výber zapíše používateľ tlačidlom „SPS vybralo“.
const cashBox = $('[data-cash]');
async function loadCash() {
  if (!getSession() || !cashBox) return;
  try {
    const picks = await rest.select('regal_events', 'select=id,at,data&kind=eq.cash_pickup&order=at.desc&limit=6') || [];
    const since = picks[0]?.at || null;
    const q = `select=id,at,site,data&kind=eq.delivery&site=eq.sps${since ? `&at=gt.${encodeURIComponent(since)}` : ''}&order=at.asc&limit=5000`;
    const dels = await rest.select('regal_events', q) || [];
    const uniq = new Map();
    for (const e of dels) uniq.set((e.data?.numbers || []).join(',') || e.id, e);
    const withCash = [...uniq.values()].filter((e) => Number(e.data?.cash) > 0);
    const total = withCash.reduce((sum, e) => sum + Number(e.data.cash), 0);
    renderCash(total, withCash, picks, since);
  } catch (e) {
    cashBox.innerHTML = `<h2>Hotovosť SPS od posledného výberu</h2><div class="empty">Nepodarilo sa načítať: ${esc(e.message || e)}</div>`;
  }
}

function renderCash(total, list, picks, since) {
  const sinceTxt = since ? new Date(since).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  const now = new Date();
  const local = `${isoDay(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  cashBox.innerHTML = `
    <div class="cash-head">
      <div><h2>Hotovosť SPS od posledného výberu</h2>
        <div class="s">${sinceTxt ? `posledný výber ${esc(sinceTxt)}` : 'zatiaľ žiadny zapísaný výber – rátajú sa všetky dobierky'}</div></div>
      <div class="cash-total">${money(total)}<small>${list.length} ${plural(list.length, 'dobierka', 'dobierky', 'dobierok')}</small></div>
    </div>
    <details class="rc"><summary>Dobierky od posledného výberu</summary>
      ${list.length ? `<table><tbody>${list.map((e) => `<tr><td class="num">${esc(new Date(e.at).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td>
        <td>${(e.data?.numbers || []).map((n) => `<code>${esc(fmtNum(n))}</code>`).join('<br>') || '—'}</td><td class="cash">${money(e.data.cash)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty" style="padding:0 12px 12px">Žiadne dobierky.</div>'}
    </details>
    <form class="cash-form" data-cash-form>
      <b>SPS vybralo</b>
      <label>Suma <input type="number" step="0.01" min="0" name="amount" value="${total.toFixed(2)}" required></label>
      <label>Kedy <input type="datetime-local" name="at" value="${local}" required></label>
      <button type="submit" class="go">Zapísať výber</button>
      <span class="cash-msg" data-cash-msg></span>
    </form>
    ${picks.length ? `<div class="sub">Posledné výbery</div><table><tbody>${picks.map((p) => {
      const diff = Number(p.data?.amount || 0) - Number(p.data?.expected || 0);
      return `<tr><td class="num">${esc(new Date(p.at).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td>
        <td class="cash">${money(p.data?.amount)}</td><td class="muted">${Math.abs(diff) >= 0.005 ? `${diff > 0 ? 'o ' + money(diff) + ' viac' : 'o ' + money(-diff) + ' menej'} ako v Regáli` : 'sedelo s Regálom'}</td></tr>`;
    }).join('')}</tbody></table>` : ''}`;
  const f = cashBox.querySelector('[data-cash-form]');
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const amount = Math.round(Number(f.amount.value) * 100) / 100;
    const at = new Date(f.at.value);
    const msg = f.querySelector('[data-cash-msg]');
    if (!(amount >= 0) || Number.isNaN(at.getTime())) { msg.textContent = 'Skontroluj sumu a čas.'; return; }
    const diff = amount - total;
    if (Math.abs(diff) >= 0.005 && !confirm(`Suma sa líši od Regálu o ${money(Math.abs(diff))} (${diff > 0 ? 'viac' : 'menej'}). Zapísať aj tak?`)) return;
    f.querySelector('button').disabled = true;
    try {
      await request('/rest/v1/regal_events', { method: 'POST', body: { kind: 'cash_pickup', site: 'sps', at: at.toISOString(), data: { amount, expected: Math.round(total * 100) / 100, count: list.length } }, responseType: 'none' });
      loadCash();
    } catch (e) {
      msg.textContent = `Nepodarilo sa zapísať: ${e.message || e}`;
      f.querySelector('button').disabled = false;
    }
  });
}

let loadSeq = 0;
async function load(day) {
  const seq = ++loadSeq;
  if (!getSession()) {
    main.innerHTML = '<div class="msg">Nie si prihlásený. Otvor <a href="./">Regál</a>, prihlás sa a potom sa sem vráť.</div>';
    return;
  }
  main.innerHTML = '<div class="msg">Načítavam…</div>';
  const [y, m, d] = day.split('-').map(Number);
  const start = new Date(y, m - 1, d).toISOString(), end = new Date(y, m - 1, d + 1).toISOString();
  try {
    const events = await rest.select('regal_events', `select=id,kind,site,at,data&at=gte.${encodeURIComponent(start)}&at=lt.${encodeURIComponent(end)}&order=at.asc&limit=2000`) || [];
    const receipts = events.filter((e) => e.kind === 'receipt');
    const accepted = receipts.flatMap((e) => e.data?.numbers || []);
    const [inRegal, released] = await Promise.all([
      byNumbers('regal_parcels', 'tracking_number,location,sector,slot', accepted),
      byNumbers('regal_released', 'tracking_number,released_at', accepted),
    ]);
    if (seq !== loadSeq) return;
    render(day, events, inRegal, released);
  } catch (e) {
    if (seq !== loadSeq) return;
    const auth = e instanceof ApiError && e.kind === 'auth';
    main.innerHTML = `<div class="msg">${auth ? 'Prihlásenie vypršalo. Otvor <a href="./">Regál</a> a prihlás sa znova.' : `Prehľad sa nepodarilo načítať: ${esc(e.message || e)}`}</div>`;
  }
}

function render(day, events, inRegal, released) {
  const receipts = events.filter((e) => e.kind === 'receipt');
  // výdaje: tá istá zásielka sa ráta raz (posledný záznam)
  const delMap = new Map();
  for (const e of events.filter((x) => x.kind === 'delivery')) delMap.set(`${e.site}:${(e.data?.numbers || []).join(',')}`, e);
  const deliveries = [...delMap.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
  const subMap = new Map();
  for (const e of events.filter((x) => x.kind === 'submit')) if (e.data?.number) subMap.set(e.data.number, e);
  const submits = [...subMap.values()].sort((a, b) => (a.at < b.at ? -1 : 1));

  const received = receipts.reduce((s, e) => s + (e.data?.numbers?.length || 0), 0);
  const couriers = [...new Set(receipts.map((e) => e.data?.courier).filter(Boolean))];
  const cnt = (site) => deliveries.filter((e) => e.site === site).reduce((s, e) => s + Math.max(1, e.data?.numbers?.length || 0), 0);
  const cash = (site) => deliveries.filter((e) => e.site === site).reduce((s, e) => s + (Number(e.data?.cash) || 0), 0);
  const today = day === isoDay(new Date());

  const tiles = `<div class="tiles">
    <div class="tile"><div class="k">Prijaté od kuriérov</div><div class="v" data-t-received>${received}</div>
      <div class="s">${receipts.length ? `${receipts.length} ${plural(receipts.length, 'príjem', 'príjmy', 'príjmov')}${couriers.length ? ` · ${esc(couriers.join(', '))}` : ''}` : 'žiadny príjem'}</div></div>
    <div class="tile"><div class="k">Vydané</div><div class="v" data-t-delivered>${cnt('sps') + cnt('packeta')}</div>
      <div class="s">SPS ${cnt('sps')} · Packeta ${cnt('packeta')}</div></div>
    <div class="tile"><div class="k">Hotovosť z dobierok</div><div class="v" data-t-cash>${money(cash('sps') + cash('packeta'))}</div>
      <div class="s">SPS ${money(cash('sps'))} · Packeta ${money(cash('packeta'))}</div></div>
    <div class="tile"><div class="k">Podané</div><div class="v" data-t-submitted>${submits.length}</div>
      <div class="s">zásielky na odoslanie</div></div>
  </div>`;

  const numRow = (n) => {
    const r = inRegal.get(n), rel = released.get(n);
    const p = r ? `<span class="p">${esc(place(r))}</span>` : rel ? `<span class="p gone">vydaná ${esc(hm(rel.released_at))}</span>` : '<span class="p none">nie je v Regáli</span>';
    return `<div><code>${esc(fmtNum(n))}</code>${p}</div>`;
  };
  const receiptHtml = receipts.length ? receipts.map((e) => {
    const nums = e.data?.numbers || [], miss = e.data?.missing || [], extra = e.data?.extra || [];
    return `<details class="rc"${receipts.length === 1 ? ' open' : ''}>
      <summary><span class="t">${esc(hm(e.at))}</span><span class="c">${esc(e.data?.courier || 'kuriér')}</span>
        <span>${nums.length} ${plural(nums.length, 'zásielka', 'zásielky', 'zásielok')}</span>
        ${miss.length ? `<span class="flag miss">chýbalo ${miss.length}</span>` : ''}${extra.length ? `<span class="flag extra">navyše ${extra.length}</span>` : ''}
        ${!miss.length && !extra.length ? '<span class="flag ok">sedelo so skenom</span>' : ''}</summary>
      <div class="nums">${nums.map(numRow).join('')}</div>
      ${miss.length ? `<div class="sub miss">Chýbali v Regáli (neprijaté)</div><div class="nums">${miss.map((n) => `<div><code>${esc(fmtNum(n))}</code></div>`).join('')}</div>` : ''}
      ${extra.length ? `<div class="sub extra">Naskenované, ale neboli na zozname</div><div class="nums">${extra.map(numRow).join('')}</div>` : ''}
    </details>`;
  }).join('') : `<div class="empty">${today ? 'Dnes zatiaľ žiadny príjem od kuriéra.' : 'V tento deň žiadny príjem od kuriéra.'}</div>`;

  const delHtml = deliveries.length ? `<table><thead><tr><th>Čas</th><th>Služba</th><th>Zásielka</th><th class="cash">Hotovosť</th></tr></thead><tbody>${deliveries.map((e) => {
    const nums = e.data?.numbers || [];
    return `<tr><td class="num">${esc(hm(e.at))}</td><td><span class="site ${e.site === 'packeta' ? 'packeta' : 'sps'}">${e.site === 'packeta' ? 'Packeta' : 'SPS'}</span></td>
      <td>${nums.length ? nums.map((n) => `<code>${esc(fmtNum(n))}</code>`).join('<br>') : '—'}${e.data?.manual ? ' <span class="muted">(ručne)</span>' : ''}</td>
      <td class="cash">${e.data?.cash ? money(e.data.cash) : '<span class="muted">—</span>'}</td></tr>`;
  }).join('')}</tbody></table>` : `<div class="empty">${today ? 'Dnes zatiaľ nič vydané.' : 'V tento deň nič vydané.'}</div>`;

  const subHtml = submits.length ? `<table><thead><tr><th>Čas</th><th>Zásielka</th></tr></thead><tbody>${submits.map((e) =>
    `<tr><td class="num">${esc(hm(e.at))}</td><td><code>${esc(fmtNum(e.data.number))}</code></td></tr>`).join('')}</tbody></table>`
    : `<div class="empty">${today ? 'Dnes zatiaľ nič podané.' : 'V tento deň nič podané.'}</div>`;

  main.innerHTML = `${tiles}
    <section data-receipts><h2>Príjem od kuriérov</h2>${receiptHtml}</section>
    <section data-deliveries><h2>Vydané zákazníkom</h2>${delHtml}</section>
    <section data-submits><h2>Podané (príjem od zákazníka)</h2>${subHtml}</section>
    <p class="note">Záznamy zapisuje rozšírenie Regál na počítači: príjem od kuriéra po „Potvrdiť“, výdaj SPS po „Potvrdenie doručenia“,
      výdaj Packety, keď ide cez políčko Heslo, a každé podanie na Balíkove. Čo sa robilo bez rozšírenia, tu nie je.</p>`;
}

$('[data-prev]').addEventListener('click', () => setDay(shift(dayInput.value, -1)));
$('[data-next]').addEventListener('click', () => setDay(shift(dayInput.value, 1)));
$('[data-today]').addEventListener('click', () => setDay(isoDay(new Date())));
dayInput.addEventListener('change', () => { if (dayInput.value) setDay(dayInput.value); });
$('[data-print]').addEventListener('click', () => {
  document.querySelectorAll('details.rc').forEach((d) => { d.open = true; });
  print();
});
setDay(dayFromUrl());
loadCash();
