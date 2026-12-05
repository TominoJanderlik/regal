import * as store from './store.js';
import * as auth from './auth.js';
import { request as apiRequest } from './api.js';
import { MapView } from './map.js';
import { Scanner, cameraPermissionState, MANUAL } from './scanner.js';
import { VideoWorkshop } from './video.js';
import { parseImportFile } from './importer.js';
import { recognize, normalize, formatNumber, getCustomFormats, saveCustomFormats } from './tracking.js';
import { locate, defaultZones, displayPoint, AREA_LABELS } from './geometry.js';
import { getConfig, saveConfig, LOCATIONS, PACKAGE_TYPES, APP_VERSION, SHELF_GROUPS, DEFAULT_PHOTO } from './config.js';
import { serialSupported, readScanner, clearScannerIfUnchanged, OPTICON_VID } from './opn.js';
import { planImport, placeText, gridPoint } from './scanimport.js';
import { readLabelPhoto, queueLabel, waitPrinted } from './label.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const timeFmt = new Intl.DateTimeFormat('sk-SK', { hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

const state = {
  filter: 'all',
  query: '',
  selected: null,        // vybraná zásielka (číslo)
  found: null,           // zásielka zobrazená vo výsledku
  verify: null,          // { state, at }
  missing: null,         // číslo, ktoré sa nenašlo
  place: null,           // { label, resolve, preview, allowAllegro }
  calibGroup: 'A',
  searchSeq: 0,
};

let map, scanner, workshop, deferredInstall = null;

// ======================================================================= štart
async function start() {
  registerServiceWorker();
  // skutočná výška hlavičky (na mobile má dva riadky) → presné rozmery mapy
  const header = $('.top');
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${header.offsetHeight}px`)).observe(header);
  bindStatic();
  map = new MapView($('#map'), {
    onSelect: (numbers) => onMapSelect(numbers),
    isExpired: (p) => (store.daysLeft(p) ?? 1) < 0,
    onPlace: (pt) => (state.quick ? onQuickTap(pt) : onPlaceTap(pt)),
    onMove: (number, pt) => onMarkerMoved(number, pt),
    onZoom: (s) => { $('#zoom-level').textContent = `${Math.round(s * 100)} %`; },
    onCalibrate: () => {},
    onActiveGroup: (g) => { state.calibGroup = g; renderCalibBar(); },
    onDragHint: () => {},
  });
  scanner = new Scanner($('#scanner-dialog'));
  workshop = new VideoWorkshop($('#video-dialog'), {
    store,
    getZones: () => store.getZones(),
    toast,
    requestPlacement: (label) => requestPlacement(label, { allowAllegro: true }),
  });

  await store.init();
  store.on('change', onDataChange);
  store.on('status', renderSync);
  store.on('notice', (n) => toast(n.text, n.kind === 'error' ? 'error' : ''));
  auth.onSessionChange(() => { renderSync(store.getStatus()); store.requestSync(0); });

  renderAll();
  state.initPhoto?.();
  initScannerImport();
  document.body.classList.toggle('admin', ADMIN);
  // čísla na stole / pred stolom sa prideľujú hneď pri ukladaní (iný režim iba v správcovskom režime)
  store.setSlotMode(ADMIN ? (localStorage.getItem(SLOT_MODE_KEY) || 'now') : 'now');
  $('#numbering-btn').addEventListener('click', () => openNumbering());
  // odkaz z rozšírenia: …/regal/?q=ČÍSLO → rovno vyhľadá zásielku
  const q0 = new URLSearchParams(location.search).get('q');
  if (q0) { $('#q').value = q0; runSearch(q0); history.replaceState(null, '', location.pathname); }
  renderSync(store.getStatus());

  if (!getConfig().supabaseUrl) openSetup();
  else if (!auth.getSession()) setTimeout(() => openLogin(), 300);
  store.syncNow({ full: true });

  // klávesové skratky: „/“ alebo Ctrl+K = hľadať
  document.addEventListener('keydown', (e) => {
    if ((e.key === '/' && !isTyping(e.target)) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault(); $('#q').focus(); $('#q').select();
    }
    if (e.key === 'Escape' && state.place && !document.querySelector('dialog[open]')) cancelPlacement();
    if (e.key === 'Escape' && state.quick && !document.querySelector('dialog[open]')) $('[data-qb-cancel]').click();
  });
}

function isTyping(t) { return t && (t.closest('input, textarea, select, [contenteditable="true"]')); }

// ======================================================================= väzby
function bindStatic() {
  const q = $('#q');
  let pasted = false, debounce;
  q.addEventListener('paste', () => { pasted = true; });
  q.addEventListener('input', (e) => {
    clearTimeout(debounce);
    if (pasted || e.inputType === 'insertFromPaste' || e.inputType === 'insertReplacementText') {
      pasted = false;
      runSearch(q.value, { exactOnly: false });     // vloženie (Ctrl+V) hľadá okamžite
    } else {
      debounce = setTimeout(() => runSearch(q.value), 260);
    }
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(debounce); runSearch(q.value); }
    if (e.key === 'Escape') { q.value = ''; runSearch(''); }
  });
  q.addEventListener('search', () => { if (!q.value) runSearch(''); });

  // Ctrl+V kdekoľvek na stránke (mimo polí) → hľadanie
  document.addEventListener('paste', (e) => {
    if (isTyping(e.target) || document.querySelector('dialog[open]')) return;
    const text = e.clipboardData?.getData('text');
    if (!text || !text.trim()) return;
    e.preventDefault();
    q.value = text.trim();
    runSearch(q.value);
  });

  $('#label-btn').addEventListener('click', openLabel);
  $('#label-dialog').addEventListener('close', () => { labelRun++; });
  $('#scan-search').addEventListener('click', async () => {
    const n = await scanner.scan('Naskenuj zásielku, ktorú hľadáš');
    if (n === MANUAL) { q.focus(); return; }
    if (n) { q.value = n; runSearch(n); }
  });
  $('#add-btn').addEventListener('click', () => (matchMedia('(max-width: 899px)').matches ? startScanSeries() : openAdd()));
  $('#menu-btn').addEventListener('click', () => openSettings());
  $('#sync-pill').addEventListener('click', onSyncPill);
  $$('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    const z = b.dataset.zoom;
    if (z === 'in') map.zoomBy(1.5); else if (z === 'out') map.zoomBy(1 / 1.5); else map.fit();
  }));
  $('[data-open-photo]').addEventListener('click', () => pickPhoto());
  // prepínač fotky: zapamätá sa v zariadení
  const photoBtn = $('[data-toggle-photo]');
  const setPhoto = (on) => {
    map.setPhotoVisible(on);
    photoBtn.setAttribute('aria-pressed', String(on));
    photoBtn.querySelector('span').textContent = on ? 'Fotka' : 'Iba zóny';
    try { localStorage.setItem('regal.showPhoto', on ? '1' : '0'); } catch { /* nevadí */ }
  };
  photoBtn.addEventListener('click', () => setPhoto(photoBtn.getAttribute('aria-pressed') !== 'true'));
  state.initPhoto = () => setPhoto(localStorage.getItem('regal.showPhoto') !== '0');
  $('[data-edit-zones]').addEventListener('click', () => { if (state.place) cancelPlacement(); startCalibration(state.calibGroup === 'A' ? 'table' : state.calibGroup); });

  $$('.bottom-nav [data-nav]').forEach((b) => b.addEventListener('click', async () => {
    const a = b.dataset.nav;
    if (a === 'search') { $('#q').focus({ preventScroll: false }); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    if (a === 'list') $('.side').scrollIntoView({ behavior: 'smooth' });
    if (a === 'scan-add') startScanSeries();
    if (a === 'submit') startSubmitScan();
  }));

  // bočný panel (počítač) a počítadlá dňa
  $$('[data-rail]').forEach((b) => b.addEventListener('click', (e) => {
    const a = b.dataset.rail;
    if (a === 'map') { showView('map'); $('.map-panel').scrollIntoView({ behavior: 'smooth' }); }
    if (a === 'list') { showView('list'); state.filter = e.target.closest('[data-rail-ret]') ? 'return' : 'all'; renderFilters(); renderList(); $('.side').scrollIntoView({ behavior: 'smooth' }); $('#list').scrollTop = 0; }
    if (a === 'prehlad' || a === 'prijem' || a === 'navod') showView(a);
    if (a === 'scan') startScanSeries();
    if (a === 'submit') startSubmitScan();
    if (a === 'label') openLabel();
    if (a === 'settings') openSettings();
  }));
  $('[data-kpi="stock"]').addEventListener('click', () => { state.filter = 'all'; renderFilters(); renderList(); });
  $('[data-kpi="floor"]').addEventListener('click', () => { showView('list'); state.filter = 'table'; renderFilters(); renderList(); });
  loadTodayEvents();
  setInterval(loadTodayEvents, 60000);

  // zatváranie dialógov
  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  bindAddForm();
  bindEditForm();
  bindPlaceBar();
  bindCalibBar();
  bindLogin();
  bindSetup();
  bindSettingsFiles();

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; updateInstallBar(); });
  window.addEventListener('appinstalled', () => { deferredInstall = null; updateInstallBar(); toast('Regál je nainštalovaný – nájdeš ho na ploche.'); });
  $('[data-install]').addEventListener('click', () => installApp());
  $('[data-install-close]').addEventListener('click', () => {
    try { localStorage.setItem('regal.installDismissed', String(Date.now())); } catch { /* nevadí */ }
    updateInstallBar();
  });
  updateInstallBar();
}

// ======================================================================= dáta → UI
function onDataChange(info) {
  // nájdená zásielka mohla zmiznúť (vydaná na inom zariadení) alebo sa zmeniť
  if (state.found) {
    const fresh = store.getParcel(state.found.tracking_number);
    if (!fresh && info.source !== 'verify') {
      if (info.released !== state.found.tracking_number) toast(`Zásielka ${state.found.tracking_number} už nie je v evidencii (vydaná inde).`);
      clearFound();
    } else if (fresh) state.found = fresh;
  }
  renderAll();
}

function renderAll() {
  renderFilters();
  renderList();
  renderNumberingBtn();
  const photo = store.getPhotoUrl() || DEFAULT_PHOTO || null;
  $('[data-toggle-photo]').hidden = !photo;   // prepínač má zmysel iba pri nahratej fotke
  map.setData({
    parcels: store.allParcels(),
    zones: store.getZones(),
    photoUrl: photo,
    selected: state.selected,
    found: state.found,
  });
  $('#no-photo').hidden = true;   // schéma je plnohodnotná mapa, fotka je voliteľná
  renderResult();
  renderDash();
}

// ---------------------------------------------------------------- zobrazenia: mapa / zásielky / denný prehľad
function showView(v) {
  const pre = v === 'prehlad', page = v === 'prijem' || v === 'navod';
  document.body.dataset.view = pre || page || v === 'list' ? v : 'map';
  $('.view-prehlad').hidden = !pre;
  $('.view-page').hidden = !page;
  if (pre) {
    const fr = $('[data-prehlad-frame]');
    if (!fr.src) fr.src = 'prehlad.html?embed=1';
    else try { fr.contentWindow.location.reload(); } catch { /* nevadí */ }
  }
  if (v === 'prijem') { renderPrijem(); loadTodayEvents(); }
  if (v === 'navod') renderNavod();
  if (pre || page) window.scrollTo({ top: 0 });
  $$('.rail [data-rail]').forEach((b) => {
    if (!['map', 'list', 'prehlad', 'prijem', 'navod'].includes(b.dataset.rail)) return;
    if (b.dataset.rail === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

// ---------------------------------------------------------------- Dnešný príjem
const LOC_ORDER = [['shelf', 'Police'], ['table', 'Stôl'], ['front', 'Pred stolom'], ['allegro', 'Allegro']];
function renderPrijem() {
  $('[data-page-title]').textContent = 'Dnešný príjem';
  const start = dayStart().getTime();
  const placed = store.allParcels().filter((p) => p.created_at && new Date(p.created_at).getTime() >= start)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const receipts = today.receipts || [];
  const inReceipt = new Map();
  for (const r of receipts) for (const n of r.data?.numbers || []) inReceipt.set(n, r);
  const hm = (t) => timeFmt.format(new Date(t));
  const sizeTxt = { s: 'malá', m: 'stredná', l: 'veľká' };
  const counts = Object.fromEntries(LOC_ORDER.map(([k]) => [k, placed.filter((p) => p.location === k).length]));
  const recHtml = receipts.length ? receipts.map((r) => {
    const nums = r.data?.numbers || [], miss = r.data?.missing || [], extra = r.data?.extra || [];
    const ok = !miss.length && !extra.length;
    return `<article class="pg-card">
      <div class="pg-rc-head"><b>${esc(hm(r.at))}</b><span>${esc(r.data?.courier || 'kuriér')}</span><span class="muted">${nums.length} ${nums.length === 1 ? 'zásielka' : nums.length < 5 ? 'zásielky' : 'zásielok'}</span>
        <span class="pg-flag ${ok ? 'ok' : 'warn'}">${ok ? 'sedelo so skenom' : `${miss.length ? `chýbalo ${miss.length}` : ''}${miss.length && extra.length ? ' · ' : ''}${extra.length ? `navyše ${extra.length}` : ''}`}</span></div>
      ${miss.length ? `<p class="pg-sub warn">Neboli naskenované do Regálu (ostali neprijaté):</p><div class="pg-nums">${miss.map((n) => `<code>${esc(formatNumber(n))}</code>`).join('')}</div>` : ''}
      ${extra.length ? `<p class="pg-sub">Naskenované, ale neboli na zozname kuriéra:</p><div class="pg-nums">${extra.map((n) => `<code>${esc(formatNumber(n))}</code>`).join('')}</div>` : ''}
    </article>`;
  }).join('') : `<p class="muted">${today.delivered == null ? 'Načítavam…' : 'Dnes zatiaľ žiadny príjem od kuriéra (zapisuje ho rozšírenie po „Potvrdiť“ na Balíkove).'}</p>`;
  const groups = LOC_ORDER.filter(([k]) => counts[k]).map(([k, label]) => `<section class="pg-card"><h3><i class="lg2 lg2-${k}"></i>${label} <span class="muted">${counts[k]}</span></h3>
    <ul class="pg-list">${placed.filter((p) => p.location === k).map((p) => {
      const r = inReceipt.get(p.tracking_number);
      return `<li><button type="button" class="pg-row" data-n="${esc(p.tracking_number)}"><code>${esc(formatNumber(p.tracking_number))}</code>
        <span class="pg-place">${esc(locText(p))}</span><span class="muted">${esc(PACKAGE_TYPES[p.package_type]?.label || 'Krabica')}${(k === 'table' || k === 'front') ? ` · ${sizeTxt[p.size] || 'stredná'}` : ''} · ${esc(hm(p.created_at))}</span>
        ${r ? `<span class="pg-flag ok">od kuriéra ${esc(hm(r.at))}</span>` : ''}</button></li>`;
    }).join('')}</ul></section>`).join('');
  $('[data-page]').innerHTML = `
    <div class="pg-tiles">
      <div class="pg-tile"><small>Dnes uložené</small><b>${placed.length}</b><span>${LOC_ORDER.map(([k, l]) => `${l} ${counts[k]}`).join(' · ')}</span></div>
      <div class="pg-tile"><small>Od kuriérov (Balíkovo)</small><b>${today.received ?? '–'}</b><span>${receipts.length} ${receipts.length === 1 ? 'príjem' : receipts.length < 5 && receipts.length ? 'príjmy' : 'príjmov'}</span></div>
    </div>
    <h3 class="pg-h">Kontrola s príjmom od kuriéra</h3>${recHtml}
    <h3 class="pg-h">Uložené dnes</h3>${groups || '<p class="muted">Dnes zatiaľ nič uložené.</p>'}`;
  $$('[data-page] .pg-row').forEach((b) => b.addEventListener('click', () => { showView('map'); $('#q').value = b.dataset.n; runSearch(b.dataset.n); }));
}

// ---------------------------------------------------------------- Návod (všeobecný – pre každé výdajné miesto)
const NV = {
  // jednoduché ilustrácie (SVG), farby ako v Regáli
  phone: `<rect x="70" y="6" width="60" height="108" rx="10" fill="#141C2F" stroke="#A3ADC4" stroke-width="2"/><rect x="78" y="18" width="44" height="30" rx="4" fill="#1E2D5C"/><path d="M84 24v18M88 24v18M91 24v18M95 24v18M99 24v18M102 24v18M106 24v18M110 24v18M114 24v18" stroke="#EEF1F7" stroke-width="1.6"/><path d="M76 33h48" stroke="#FF5A5A" stroke-width="1.5"/><rect x="78" y="56" width="44" height="40" rx="4" fill="#0F1729"/><rect x="82" y="60" width="16" height="10" rx="2" fill="#1E2D5C"/><rect x="101" y="60" width="16" height="10" rx="2" fill="#1E2D5C"/><rect x="82" y="76" width="35" height="16" rx="3" fill="#8A6A48"/><circle cx="106" cy="84" r="5" fill="#FFC21A"/>`,
  receipt: `<rect x="40" y="10" width="120" height="100" rx="10" fill="#141C2F" stroke="#232D46" stroke-width="2"/><g font-family="Barlow,sans-serif" font-size="9" fill="#EEF1F7"><rect x="52" y="24" width="10" height="10" rx="2" fill="#2FA77B"/><path d="M54 29l3 3 4-6" stroke="#fff" stroke-width="1.6" fill="none"/><text x="68" y="32">SK… 1A</text><rect x="52" y="42" width="10" height="10" rx="2" fill="#2FA77B"/><path d="M54 47l3 3 4-6" stroke="#fff" stroke-width="1.6" fill="none"/><text x="68" y="50">SK… 2A</text><rect x="52" y="60" width="10" height="10" rx="2" fill="none" stroke="#FF6B6B" stroke-width="1.6"/><text x="68" y="68" fill="#FF9E9E">SK… 7Z chýba</text><rect x="52" y="82" width="96" height="18" rx="6" fill="#FFC21A"/><text x="100" y="94" text-anchor="middle" fill="#16203A" font-weight="700">Potvrdiť</text></g><rect x="150" y="20" width="4" height="12" fill="#2FA77B"/><rect x="150" y="38" width="4" height="12" fill="#2FA77B"/><rect x="150" y="56" width="4" height="12" fill="#FF6B6B"/>`,
  heslo: `<rect x="20" y="40" width="160" height="40" rx="12" fill="#070B16" stroke="#FFC21A" stroke-width="2"/><g font-family="Barlow,sans-serif"><text x="32" y="65" font-size="16" font-weight="700" fill="#EEF1F7" letter-spacing="2">K7Q2M9</text><text x="170" y="64" font-size="10" fill="#A3ADC4" text-anchor="end">Enter ⏎</text><rect x="14" y="88" width="80" height="20" rx="6" fill="#1E2D5C"/><text x="54" y="101.5" font-size="9" text-anchor="middle" fill="#B7CCFF">6 znakov = SPS</text><rect x="100" y="88" width="88" height="20" rx="6" fill="#3A1E10"/><text x="144" y="101.5" font-size="9" text-anchor="middle" fill="#FF9E6E">5 znakov = Packeta</text></g><text x="20" y="28" font-family="Barlow,sans-serif" font-size="10" fill="#A3ADC4">políčko Heslo na Balíkove a Packete</text>`,
  found: `<rect x="10" y="12" width="110" height="96" rx="10" fill="#0F1729"/><g fill="#1E2D5C"><rect x="18" y="20" width="22" height="18" rx="3"/><rect x="44" y="20" width="22" height="18" rx="3"/><rect x="70" y="20" width="22" height="18" rx="3"/><rect x="18" y="48" width="22" height="18" rx="3"/><rect x="70" y="48" width="22" height="18" rx="3"/></g><rect x="44" y="48" width="22" height="18" rx="3" fill="#1E2D5C" stroke="#FFC21A" stroke-width="3"/><rect x="16" y="38" width="80" height="4" fill="#8A6A48"/><rect x="16" y="66" width="80" height="4" fill="#8A6A48"/><rect x="18" y="80" width="74" height="22" rx="4" fill="#8A6A48"/><rect x="128" y="30" width="64" height="58" rx="10" fill="#FFC21A"/><g font-family="Barlow,sans-serif" fill="#16203A" text-anchor="middle"><text x="160" y="62" font-size="24" font-weight="700">B2</text><text x="160" y="78" font-size="9">Polica, sektor</text></g>`,
  search: `<rect x="20" y="20" width="160" height="34" rx="12" fill="#141C2F" stroke="#FFC21A" stroke-width="2"/><circle cx="38" cy="37" r="6" fill="none" stroke="#A3ADC4" stroke-width="2"/><path d="m42 41 5 5" stroke="#A3ADC4" stroke-width="2"/><text x="54" y="42" font-family="Barlow,sans-serif" font-size="12" font-weight="700" fill="#EEF1F7">SK1234 567890</text><rect x="60" y="66" width="80" height="40" rx="10" fill="#FFC21A"/><text x="100" y="92" text-anchor="middle" font-family="Barlow,sans-serif" font-size="18" font-weight="700" fill="#16203A">Stôl 4</text>`,
  move: `<rect x="10" y="14" width="180" height="92" rx="10" fill="#8A6A48" stroke="#5E4630" stroke-width="3"/><rect x="40" y="40" width="36" height="28" rx="4" fill="#D2A86E" stroke="#8A6A40" stroke-width="2" opacity=".35" stroke-dasharray="4 3"/><path d="M80 54h40" stroke="#FFC21A" stroke-width="3" stroke-dasharray="5 4"/><path d="M118 48l8 6-8 6" fill="#FFC21A"/><rect x="128" y="38" width="38" height="30" rx="4" fill="#D2A86E" stroke="#FFC21A" stroke-width="3"/><path d="M145 38v30" stroke="#E9D3A8" stroke-width="5"/><circle cx="147" cy="53" r="9" fill="#111"/><text x="147" y="57" text-anchor="middle" font-family="Barlow,sans-serif" font-size="11" font-weight="700" fill="#fff">3</text><path d="M150 72c6 8 10 14 8 24" stroke="#EEF1F7" stroke-width="5" stroke-linecap="round" fill="none"/>`,
  submit: `<path d="M60 40l40-20 40 20v40l-40 20-40-20z" fill="#D2A86E" stroke="#8A6A40" stroke-width="2"/><path d="M60 40l40 20 40-20M100 60v40" stroke="#8A6A40" stroke-width="2" fill="none"/><path d="M100 16V2m-8 8 8-8 8 8" stroke="#FFC21A" stroke-width="3" fill="none" stroke-linecap="round"/><rect x="146" y="44" width="40" height="56" rx="7" fill="#141C2F" stroke="#A3ADC4" stroke-width="2"/><path d="M154 60v18M158 60v18M161 60v18M165 60v18M169 60v18M173 60v18M177 60v18" stroke="#EEF1F7" stroke-width="1.4"/>`,
  label: `<rect x="14" y="20" width="56" height="88" rx="9" fill="#141C2F" stroke="#A3ADC4" stroke-width="2"/><circle cx="42" cy="58" r="14" fill="none" stroke="#EEF1F7" stroke-width="2"/><circle cx="42" cy="58" r="6" fill="#EEF1F7"/><path d="M80 60h30" stroke="#FFC21A" stroke-width="3" stroke-dasharray="5 4"/><path d="M108 54l8 6-8 6" fill="#FFC21A"/><rect x="122" y="40" width="66" height="40" rx="4" fill="#FFFFFF"/><path d="M128 46v20M131 46v20M133 46v20M136 46v20M140 46v20M142 46v20M145 46v20M149 46v20M151 46v20M154 46v20M158 46v20M160 46v20M163 46v20M167 46v20M169 46v20M172 46v20M176 46v20M179 46v20M182 46v20" stroke="#111" stroke-width="1.6"/><text x="155" y="76" text-anchor="middle" font-family="ui-monospace,monospace" font-size="7" fill="#111">SK1234 567890</text>`,
  day: `<g font-family="Barlow,sans-serif"><rect x="10" y="16" width="56" height="42" rx="8" fill="#141C2F" stroke="#232D46"/><text x="20" y="32" font-size="8" fill="#A3ADC4">PRIJATÉ</text><text x="20" y="50" font-size="16" font-weight="700" fill="#EEF1F7">24</text><rect x="72" y="16" width="56" height="42" rx="8" fill="#141C2F" stroke="#232D46"/><text x="82" y="32" font-size="8" fill="#A3ADC4">VYDANÉ</text><text x="82" y="50" font-size="16" font-weight="700" fill="#EEF1F7">19</text><rect x="134" y="16" width="56" height="42" rx="8" fill="#141C2F" stroke="#232D46"/><text x="144" y="32" font-size="8" fill="#A3ADC4">PODANÉ</text><text x="144" y="50" font-size="16" font-weight="700" fill="#EEF1F7">3</text><rect x="10" y="66" width="180" height="42" rx="8" fill="#1E2740"/><text x="20" y="84" font-size="9" fill="#A3ADC4">Hotovosť od posledného výberu</text><text x="20" y="100" font-size="15" font-weight="700" fill="#FFC21A">412,30 €</text><rect x="120" y="80" width="62" height="20" rx="6" fill="#FFC21A"/><text x="151" y="94" text-anchor="middle" font-size="9" font-weight="700" fill="#16203A">SPS vybralo</text></g>`,
  sync: `<rect x="30" y="40" width="140" height="36" rx="18" fill="#141C2F" stroke="#232D46" stroke-width="2"/><circle cx="52" cy="58" r="6" fill="#2FA77B"/><text x="66" y="62" font-family="Barlow,sans-serif" font-size="12" fill="#EEF1F7">Synchronizované</text><path d="M100 92a14 14 0 1 1 10-4" stroke="#FFC21A" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M112 82l-2 7-7-2" stroke="#FFC21A" stroke-width="3" fill="none" stroke-linecap="round"/><text x="128" y="98" font-family="Barlow,sans-serif" font-size="10" fill="#A3ADC4">F5</text>`,
};
function renderNavod() {
  $('[data-page-title]').textContent = 'Návod';
  const step = (n, title, body, img) => `<article class="pg-card nv"><span class="nv-n">${n}</span><div class="nv-txt"><h3>${title}</h3>${body}</div>
    <svg class="nv-img" viewBox="0 0 200 120" role="img" aria-label="${title}">${NV[img]}</svg></article>`;
  $('[data-page]').innerHTML = `
    <p class="nv-lead">Regál ukazuje, kde na výdajnom mieste leží ktorá zásielka. Zásielky sa ukladajú mobilom alebo skenerom, vydávajú sa na počítači cez Balíkovo (SPS) a Packetu s pomocou rozšírenia Regál v prehliadači.</p>
    <h3 class="pg-h">Príjem od kuriéra</h3>
    ${step(1, 'Naskenuj a ulož zásielky', '<p>Na mobile <b>Skenovať a pridať</b> → naskenuj kód → ťukni na miesto na mape (polica, stôl, pred stolom). Pri stole a pred stolom vyber veľkosť <b>Malá / Stredná / Veľká</b>.</p><p>Ak má balík číslo na stole, Regál ho ukáže – napíš ho fixkou na balík. Väčšie množstvo naraz: skenerom a na počítači <b>Zo skenera</b>.</p>', 'phone')}
    ${step(2, 'Potvrď príjem na Balíkove', '<p>Otvor <b>Príjem od kuriéra</b>. Rozšírenie samo zaškrtne zásielky, ktoré sú v Regáli, a ukáže, čo chýba (červená) alebo čo je navyše. Vyber kuriéra a klikni <b>Potvrdiť</b>.</p><p>Výsledok kontroly ostane uložený v menu <b>Dnešný príjem</b>.</p>', 'receipt')}
    <h3 class="pg-h">Výdaj zákazníkovi</h3>
    ${step(3, 'Zadaj heslo od zákazníka', '<p>Tmavé políčko <b>Heslo</b> je stále na Balíkove aj na Packete. Napíš heslo a stlač <b>Enter</b>: 6 znakov otvorí výdaj SPS, 5 znakov výdaj Packety.</p>', 'heslo')}
    ${step(4, 'Nájdi balík a vydaj', '<p>Regál ukáže, kde zásielka leží – miesto svieti na mape a zobrazí sa veľká karta. Pri dobierke vyber hotovosť. Ďalší <b>Enter</b> zásielku vydá a Regál ju sám odstráni z mapy.</p><p>Keď si zásielku vydal inak a v Regáli ostala, daj pri nej <b>Vydaná</b>.</p>', 'found')}
    <h3 class="pg-h">Ďalšie</h3>
    ${step(5, 'Hľadať zásielku', '<p>Napíš alebo naskenuj číslo do hľadania hore. Miesto sa zvýrazní a ukáže sa karta s miestom.</p>', 'search')}
    ${step(6, 'Presunúť balík', '<p>Balík na stole alebo pred stolom <b>podrž</b> myšou či prstom a potiahni na nové miesto. Na police: v karte zásielky <b>Presunúť</b>.</p>', 'move')}
    ${step(7, 'Podanie – zákazník posiela balík', '<p>Na mobile <b>Podanie</b> → naskenuj balík. Číslo sa samo vpíše na Balíkove do <b>Príjem od zákazníka</b>.</p>', 'submit')}
    ${step(8, 'Kód sa nedá naskenovať', '<p>Na mobile ikona tlačiarne → <b>Odfotiť etiketu</b>. Regál prečíta číslo a na počítači sa vytlačí nový malý štítok s kódom (ak je pripojená tlačiareň štítkov a beží program na tlač).</p>', 'label')}
    ${step(9, 'Denný prehľad a hotovosť', '<p>V menu <b>Denný prehľad</b>: príjmy, výdaje, podania a hotovosť z dobierok od posledného výberu. Keď si kuriér hotovosť vyberie, klikni <b>SPS vybralo</b> a zadaj sumu.</p>', 'day')}
    ${step(10, 'Keď niečo nejde', '<p>Pozri stav pri hľadaní – keď nie je zelený, klikni naň. Pomôže aj obnoviť stránku (F5). Bez internetu sa zmeny uložia a odošlú, keď sa pripojenie vráti.</p>', 'sync')}`;
}

// ---------------------------------------------------------------- počítadlá dňa a bočný panel
const OLD_DAYS = 6;
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const isOld = (p) => p.created_at && Date.now() - new Date(p.created_at).getTime() > OLD_DAYS * 86400000;
const today = { delivered: null, sps: 0, packeta: 0, received: null, receipts: [], loading: false };

async function loadTodayEvents() {
  if (!auth.getUser?.() || !navigator.onLine || today.loading) return;
  today.loading = true;
  try {
    const since = encodeURIComponent(dayStart().toISOString());
    const rows = await apiRequest(`/rest/v1/regal_events?select=kind,site,at,data&at=gte.${since}&kind=in.(receipt,delivery)&order=at.asc&limit=2000`);
    const del = new Set(), rec = new Set();
    let sps = 0, pk = 0;
    for (const r of rows || []) {
      if (r.kind === 'delivery') {
        const key = `${r.site}:${r.data?.number || r.data?.numbers?.join(',') || Math.random()}`;
        if (del.has(key)) continue;
        del.add(key);
        const n = Array.isArray(r.data?.numbers) ? r.data.numbers.length : 1;
        if (r.site === 'packeta') pk += n; else sps += n;
      } else if (r.kind === 'receipt') for (const n of r.data?.numbers || []) rec.add(n);
    }
    Object.assign(today, { delivered: sps + pk, sps, packeta: pk, received: rec.size, receipts: (rows || []).filter((r) => r.kind === 'receipt') });
  } catch { /* počítadlá nie sú dôležité – skúsi sa znova o minútu */ }
  today.loading = false;
  renderDash();
  if (document.body.dataset.view === 'prijem') renderPrijem();
}

function renderDash() {
  const all = store.allParcels();
  const c = store.counts();
  const start = dayStart().getTime();
  const placed = all.filter((p) => p.created_at && new Date(p.created_at).getTime() >= start).length;
  const set = (k, v, sub) => {
    const el = $(`[data-kpi="${k}"]`);
    if (!el) return;
    $('[data-kv]', el).textContent = v;
    if (sub != null) $('[data-ks]', el).textContent = sub;
  };
  set('stock', String(all.length), all.length === 1 ? 'zásielka' : all.length < 5 ? 'zásielky' : 'zásielok');
  const bar = $('[data-kpi="stock"] [data-kb]');
  if (bar) bar.innerHTML = [['shelf', 'var(--c-shelf)'], ['table', 'var(--c-table)'], ['front', 'var(--c-front)'], ['allegro', 'var(--c-allegro)']]
    .filter(([k]) => c[k]).map(([k, col]) => `<span style="flex:${c[k]};background:${col}" title="${esc(LOCATIONS[k].short)}: ${c[k]}"></span>`).join('');
  set('today', String(placed), 'v Regáli');
  set('delivered', today.delivered == null ? '–' : String(today.delivered), today.delivered == null ? '' : `SPS ${today.sps} · Packeta ${today.packeta}`);
  set('floor', `${c.table || 0} · ${c.front || 0}`, `ďalšie č. ${store.nextSlot('table')} / ${store.nextSlot('front')}`);
  const rc = $('[data-rail-count]'); if (rc) rc.textContent = String(all.length);
  const rr = $('[data-rail-ret]'); if (rr) { const n = store.counts().ret; rr.hidden = !n; rr.textContent = String(n); }
  const rt = (k, v) => { const e = $(`[data-rt="${k}"]`); if (e) e.textContent = v; };
  rt('placed', String(placed));
  rt('delivered', today.delivered == null ? '–' : String(today.delivered));
  rt('received', today.received == null ? '–' : String(today.received));
  const user = auth.getUser?.();
  const name = user?.email ? user.email.split('@')[0] : 'Neprihlásený';
  const ini = $('[data-ru-initial]'); if (ini) ini.textContent = (name[0] || '?').toUpperCase();
  const nm = $('[data-ru-name]'); if (nm) nm.textContent = name;
  const sy = $('[data-ru-sync]'); if (sy) sy.textContent = $('#sync-pill .txt')?.textContent || '';
}

function locText(p) {
  if (p.location === 'shelf') return `Polica ${p.sector}`;
  const base = LOCATIONS[p.location]?.label || p.location;
  return p.slot ? `${base} · č. ${p.slot}` : base;
}

// ---------------------------------------------------------------- stôl / pred stolom: poradové čísla
// Balík na stole alebo pred stolom dostane číslo (spoločné 1, 2, 3…), ktoré sa napíše fixkou na balík.
const FLOOR_GRID = { table: { cols: 6, rows: 3 }, front: { cols: 8, rows: 2 } };
const isFloor = (loc) => loc === 'table' || loc === 'front';
/** Bod na mape podľa čísla – balíky sa na stole zoradia podľa poradia. */
function floorPoint(loc, slot, extra = 0) {
  const q = store.getZones()?.groups?.[loc]?.quad;
  if (!q) return [0.5, 0.5];
  // bez čísla: ďalšie miesto podľa počtu balíkov, ktoré už na tom mieste ležia
  const idx = slot ? slot - 1 : store.allParcels().filter((p) => p.location === loc).length + extra;
  return gridPoint(q, Math.max(0, idx), FLOOR_GRID[loc]);
}
/** Miesto pre tlačidlá „Na stôl“ / „Pred stôl“ (bez ťukania na mapu). */
function floorPlace(number, loc) {
  const ex = store.getParcel(number);
  const slot = store.slotFor(number, loc);
  if (ex && ex.location === loc && ex.x != null) return { location: loc, sector: null, x: ex.x, y: ex.y, slot };
  const [x, y] = floorPoint(loc, slot);
  return { location: loc, sector: null, x, y, slot };
}
/** Čísla pre dávku zásielok (náhľad aj uloženie zo skenera) – stôl a pred stolom zvlášť. */
function planSlots(items) {
  const taken = { table: [], front: [] };
  return items.map((it) => {
    if (!isFloor(it.location)) return { slot: null, keep: false };
    const ex = store.getParcel(it.number);
    const keep = Boolean(ex && ex.location === it.location);
    const slot = keep ? (ex.slot ?? null) : store.getSlotMode() === 'now' ? store.nextSlot(it.location, it.number, taken[it.location]) : null;
    if (slot) taken[it.location].push(slot);
    return { slot, keep, ex };
  });
}
// stôl = čierna fixka, pred stolom = modrá
const INK = { table: 'čiernou', front: 'modrou' };
const slotBadge = (loc, slot) => `<span class="si-slot ${loc}">${slot ?? '–'}</span>`;

// ---------------------------------------------------------------- „Očíslovať stôl“: čísla naraz pre balíky bez čísla
const SLOT_MODE_KEY = 'regal.slotMode';
// správcovský režim (úprava zón, fotka, video) – zapína sa v prehliadači: localStorage regal.admin = 1
const ADMIN = (() => { try { return localStorage.getItem('regal.admin') === '1'; } catch { return false; } })();
/** Balíky na stole / pred stolom bez čísla – stôl, potom pred stolom, zľava doprava. */
function unnumbered() {
  const order = { table: 0, front: 1 };
  return store.allParcels().filter((p) => isFloor(p.location) && !p.slot)
    .sort((a, b) => order[a.location] - order[b.location] || (a.x ?? 0) - (b.x ?? 0) || (a.y ?? 0) - (b.y ?? 0));
}
// balíky, ktoré ležali na stole / pred stolom ešte pred zavedením čísel (1. 12. 2026) – v zozname predvolene nevybrané
const SLOT_START = Date.parse('2026-12-01T13:45:00Z');
const isOldFloor = (p) => Date.parse(p.client_updated_at || p.created_at || 0) < SLOT_START;
const codeHtml = (n) => { const f = formatNumber(n); return `${esc(f.slice(0, -4))}<b>${esc(f.slice(-4))}</b>`; };

function openNumbering() {
  const d = $('#numbering-dialog');
  const body = $('[data-nb-body]', d);
  const list = unnumbered();
  if (!d.open) d.showModal();
  if (!list.length) {
    body.innerHTML = `<p>Na stole ani pred stolom nie je žiadny balík bez čísla.</p>
      <div class="actions"><button type="button" class="btn primary" data-nb-done>Zavrieť</button></div>`;
    $('[data-nb-done]', body).addEventListener('click', () => d.close());
    return;
  }
  const label = (loc) => (loc === 'table' ? 'Stôl · čiernou' : 'Pred stolom · modrou');
  list.sort((a, b) => isOldFloor(a) - isOldFloor(b));   // stabilné: nové hore, staršie dole
  const row = (p, i) => `
      <li><label class="si-check"><input type="checkbox" data-nb-on="${i}"${isOldFloor(p) ? '' : ' checked'}> <span class="si-slot ${p.location}" data-nb-slot="${i}"></span>
        <span class="mono">${codeHtml(p.tracking_number)}</span></label><span class="si-st">${label(p.location)}</span></li>`;
  const firstOld = list.findIndex(isOldFloor);
  body.innerHTML = `
    <p>Tieto balíky ešte nemajú číslo. Vyber, ktoré očíslovať – potom ich podľa zoznamu popíšeš fixkou.</p>
    <ul class="si-list nb-list">${list.map((p, i) => `${i === firstOld ? `<li class="nb-sep">Staršie balíky – ležali tu ešte pred zavedením čísel</li>` : ''}${row(p, i)}`).join('')}</ul>
    <div class="actions split"><button type="button" class="btn" data-nb-cancel>Zrušiť</button><button type="button" class="btn primary" data-nb-go></button></div>`;
  const plan = () => {
    const taken = { table: [], front: [] };
    return list.map((p, i) => {
      if (!$(`[data-nb-on="${i}"]`, body).checked) return null;
      const s = store.nextSlot(p.location, p.tracking_number, taken[p.location]);
      taken[p.location].push(s);
      return s;
    });
  };
  const update = () => {
    const slots = plan();
    slots.forEach((s, i) => { $(`[data-nb-slot="${i}"]`, body).textContent = s ?? '–'; });
    const n = slots.filter(Boolean).length;
    const go = $('[data-nb-go]', body);
    go.textContent = n ? `Očíslovať ${n} ${n === 1 ? 'balík' : n < 5 ? 'balíky' : 'balíkov'}` : 'Nič nie je vybrané';
    go.disabled = !n;
  };
  body.addEventListener('change', update);
  update();
  $('[data-nb-cancel]', body).addEventListener('click', () => d.close());
  $('[data-nb-go]', body).addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const slots = plan();
    const done = [];
    for (const [i, p] of list.entries()) {
      if (!slots[i]) continue;
      await store.saveParcel({ tracking_number: p.tracking_number, slot: slots[i] });
      done.push({ ...p, slot: slots[i] });
    }
    renderAll();
    body.innerHTML = `<div class="si-write"><b>Napíš fixkou na balíky:</b><ul>${done.map((p) => `
        <li>${slotBadge(p.location, p.slot)}<span class="mono">${codeHtml(p.tracking_number)}</span><span class="si-st">${label(p.location)}</span></li>`).join('')}</ul></div>
      <div class="actions"><button type="button" class="btn primary" data-nb-done>Hotovo</button></div>`;
    $('[data-nb-done]', body).addEventListener('click', () => d.close());
  });
}

function renderNumberingBtn() {
  const n = unnumbered().filter((p) => !isOldFloor(p)).length;
  const b = $('#numbering-btn');
  b.hidden = !n;
  $('[data-nb-count]', b).textContent = n;
}

function renderFilters() {
  const c = store.counts();
  const items = [['all', 'Všetky', c.all], ['table', 'Stôl', c.table], ['front', 'Pred stolom', c.front], ['shelf', 'Police', c.shelf], ['allegro', 'Allegro', c.allegro]];
  if (c.ret || state.filter === 'return') items.push(['return', 'Na vrátenie', c.ret]);
  $('#filters').innerHTML = items.map(([k, label, n]) =>
    `<button type="button" data-filter="${k}"${k === 'return' ? ' class="f-return"' : ''} aria-pressed="${state.filter === k}">${label} <b>${n || 0}</b></button>`).join('');
  $$('#filters button').forEach((b) => b.addEventListener('click', () => { state.filter = b.dataset.filter; renderFilters(); renderList(); }));
}

/** Štítok lehoty SPS: po lehote / končí dnes / zajtra. */
function expiryBadge(p, long = false) {
  const d = store.daysLeft(p);
  if (d == null || d > 1) return long && d != null ? `<span class="chip">Lehota ešte ${d} ${d < 5 ? 'dni' : 'dní'}</span>` : '';
  const t = d < 0 ? `Po lehote ${-d} ${-d === 1 ? 'deň' : -d < 5 ? 'dni' : 'dní'} – vrátiť` : d === 0 ? 'Lehota končí dnes' : 'Lehota končí zajtra';
  return long ? `<span class="chip exp ${d < 0 ? 'bad' : 'warn'}">${t}</span>` : `<span class="exp ${d < 0 ? 'bad' : 'warn'}">${d < 0 ? `po lehote ${-d} d` : d === 0 ? 'končí dnes' : 'končí zajtra'}</span> · `;
}
function expiryNote() {
  const at = store.expirySeenAt();
  return `Lehoty sa načítajú z Balíkova, keď otvoríš <b>Aktuálny stav skladu</b>${at ? ` (naposledy ${esc(dateFmt.format(new Date(at)))})` : ' – zatiaľ sa nenačítali'}.`;
}

function renderList() {
  let list = store.allParcels();
  if (state.filter === 'return') list = list.filter((p) => (store.daysLeft(p) ?? 1) <= 0).sort((a, b) => store.daysLeft(a) - store.daysLeft(b));
  else if (state.filter !== 'all') list = list.filter((p) => p.location === state.filter);
  const q = normalize(state.query);
  if (q && q.length >= 3 && !store.getParcel(q)) list = list.filter((p) => p.tracking_number.includes(q));
  const ul = $('#list');
  if (!list.length) {
    const any = store.allParcels().length;
    ul.innerHTML = `<li class="empty">${state.filter === 'return' ? `Žiadna zásielka nie je po lehote. ${expiryNote()}` : any ? 'V tomto filtri nie je žiadna zásielka.' : 'Zatiaľ tu nie je žiadna zásielka.'}
      ${any ? '' : '<br><button type="button" class="btn primary" data-empty-add>Pridať prvú zásielku</button>'}</li>`;
    $('[data-empty-add]', ul)?.addEventListener('click', () => openAdd());
    return;
  }
  ul.innerHTML = (state.filter === 'return' ? `<li class="exp-note">${expiryNote()}</li>` : '') + list.slice(0, 500).map((p) => `
    <li><button type="button" class="prow" data-n="${esc(p.tracking_number)}" aria-current="${state.selected === p.tracking_number}">
      <span class="bar loc-${p.location}"></span>
      <span class="num">${esc(formatNumber(p.tracking_number))}</span>
      <span class="tag${p.slot ? ` slot-${p.location}` : ''}">${p.location === 'shelf' ? esc(p.sector) : p.slot ? `č.${p.slot}` : ''}</span>
      <span class="where">${expiryBadge(p)}${esc(locText(p))} · ${PACKAGE_TYPES[p.package_type]?.label || 'Krabica'}${p._pending ? ' · <span class="pend">čaká na odoslanie</span>' : ''}</span>
    </button></li>`).join('');
  $$('.prow', ul).forEach((b) => b.addEventListener('click', () => {
    const p = store.getParcel(b.dataset.n);
    if (p) { if (document.body.dataset.view === 'list') showView('map'); showFound(p); if (matchMedia('(max-width: 899px)').matches) $('.map-panel').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }));
}

// ======================================================================= hľadanie
async function runSearch(raw, opts = {}) {
  const seq = ++state.searchSeq;
  state.query = raw;
  const n = normalize(raw);
  state.missing = null;
  if (!n) { clearFound(); renderList(); return; }
  const local = store.getParcel(n);
  if (local) {
    showFound(local, { verify: true });
    return;
  }
  clearFound(false);
  renderList();
  if (n.length < 5) { renderResult(); return; }
  // lokálne nie je → overíme v databáze (cache môže byť neaktuálna)
  state.missing = { number: n, checking: true };
  renderResult();
  const res = await store.verifyParcel(n);
  if (seq !== state.searchSeq) return;
  if (res.parcel && res.state !== 'missing') { state.missing = null; showFound(res.parcel, { verify: false, verifyState: res.state }); return; }
  state.missing = { number: n, checking: false, offline: res.state === 'offline' || res.state === 'unverified' };
  renderResult();
}

function showFound(p, { verify = true, verifyState = null, focus = true } = {}) {
  if (document.body.dataset.view === 'list' && focus) showView('map');
  state.found = p;
  state.selected = p.tracking_number;
  state.missing = null;
  state.verify = verifyState ? { state: verifyState, at: Date.now() } : { state: 'checking' };
  renderAll();
  if (focus) {
    // na mobile karta výsledku prekrýva spodok mapy → zásielku centrujeme do viditeľnej časti nad ňou
    // na počítači je karta vpravo hore → zásielku centrujeme do voľnej časti vľavo od nej
    const card = $('#result');
    const mobile = matchMedia('(max-width: 899px)').matches;
    const overlay = !card.hidden && getComputedStyle(card).position === 'absolute';
    const padBottom = mobile && overlay ? card.offsetHeight + 12 : 0;
    const padRight = !mobile && overlay ? card.offsetWidth + 24 : 0;
    map.focusOn(displayPoint(p, store.getZones()), p.location === 'shelf' || p.location === 'allegro' ? 2.2 : 2.8, { padBottom, padRight });
  }
  if (verify) {
    const seq = state.searchSeq;
    store.verifyParcel(p.tracking_number).then((res) => {
      if (state.found?.tracking_number !== p.tracking_number || seq !== state.searchSeq) return;
      if (res.state === 'missing') {
        state.found = null; state.selected = null;
        state.missing = { number: p.tracking_number, checking: false, wasLocal: true };
        renderAll();
        return;
      }
      state.verify = { state: res.state, at: Date.now() };
      if (res.parcel) state.found = res.parcel;
      renderAll();
    });
  }
}

function clearFound(render = true) {
  map.padBottom = 0;
  map.padRight = 0;
  state.found = null; state.selected = null; state.verify = null;
  if (render) renderAll();
}

function renderResult() {
  const box = $('#result');
  if (state.place || state.quick) { box.hidden = true; return; }
  const p = state.found;
  if (!p && !state.missing) { box.hidden = true; return; }
  box.hidden = false;

  if (!p) {
    const m = state.missing;
    const partial = store.allParcels().filter((x) => x.tracking_number.includes(m.number) || m.number.includes(x.tracking_number.slice(-6))).slice(0, 4);
    box.innerHTML = `
      <button type="button" class="icon-btn result-close" data-res-close aria-label="Zavrieť">✕</button>
      <div class="res-empty">
        <p class="res-number">${esc(formatNumber(m.number))}</p>
        <p>${m.checking ? 'Overujem v databáze…' : m.wasLocal ? 'Zásielka v databáze už nie je – pravdepodobne bola vydaná na inom zariadení.' : m.offline ? 'Lokálne sa nenašla a databázu sa teraz nedá overiť (offline alebo neprihlásený).' : 'Táto zásielka nie je v evidencii.'}</p>
        ${partial.length ? `<p class="muted">Podobné čísla:</p><div class="suggest">${partial.map((x) => `<button type="button" class="btn small" data-pick="${esc(x.tracking_number)}">${esc(formatNumber(x.tracking_number))}</button>`).join('')}</div>` : ''}
        ${m.checking ? '' : `<div class="actions"><button type="button" class="btn primary" data-add-this>Pridať túto zásielku</button></div>`}
      </div>`;
    $('[data-res-close]', box).addEventListener('click', () => { state.missing = null; renderResult(); });
    $$('[data-pick]', box).forEach((b) => b.addEventListener('click', () => { $('#q').value = b.dataset.pick; runSearch(b.dataset.pick); }));
    $('[data-add-this]', box)?.addEventListener('click', () => quickAdd(m.number));
    return;
  }

  const v = state.verify || { state: 'checking' };
  const verifyText = {
    checking: 'Overujem v databáze…',
    verified: `Overené v databáze ${timeFmt.format(new Date(v.at || Date.now()))}`,
    pending: 'Uložené v tomto zariadení, čaká na odoslanie',
    offline: 'Bez spojenia – údaj z poslednej synchronizácie',
    unverified: 'Neoverené – prihlás sa pre synchronizáciu',
  }[v.state] || '';
  const carrier = recognize(p.tracking_number, { strict: true }).carrier;
  const big = p.location === 'shelf' ? p.sector : p.location === 'allegro' ? 'Allegro' : p.slot ? String(p.slot) : p.location === 'table' ? 'Stôl' : 'Pred stolom';
  const where = p.location === 'shelf' ? 'Polica, sektor' : p.location === 'allegro' ? 'Fialová polica'
    : p.slot ? `${p.location === 'table' ? 'Stôl · čierne' : 'Pred stolom · modré'} číslo na balíku` : p.location === 'table' ? 'Pracovný stôl' : 'Na zemi';
  const movable = p.location === 'table' || p.location === 'front';
  box.innerHTML = `
    <button type="button" class="icon-btn result-close" data-res-close aria-label="Zavrieť">✕</button>
    <div class="res-head">
      <div class="res-number">${esc(formatNumber(p.tracking_number))}</div>
      ${carrier ? `<div class="res-carrier">${esc(carrier)}</div>` : ''}
    </div>
    <div class="res-place${p.location === 'allegro' ? ' allegro' : ''}${p.slot ? ` slot-${p.location}` : ''}">
      <span class="big">${esc(big)}</span><span class="where">${esc(where)}</span>
    </div>
    <div class="res-meta">
      <span class="chip">${PACKAGE_TYPES[p.package_type]?.label || 'Krabica'}</span>
      ${p.is_allegro ? '<span class="chip allegro">Allegro</span>' : ''}
      ${p.created_at ? `<span class="chip">Pridaná ${esc(dateFmt.format(new Date(p.created_at)))}</span>` : ''}
      ${expiryBadge(p, true)}
    </div>
    ${p.note ? `<p class="res-note">${esc(p.note)}</p>` : ''}
    <div class="res-state" data-state="${v.state}" role="status">${esc(verifyText)}</div>
    <div class="res-actions">
      <button type="button" class="btn danger release-btn" data-release>Vydaj zásielku</button>
      <button type="button" class="btn" data-move>Presunúť</button>
      <button type="button" class="btn" data-edit>Upraviť</button>
    </div>
    ${movable ? '<p class="res-hint">Bod na mape môžeš aj priamo potiahnuť na nové miesto.</p>' : ''}`;
  $('[data-res-close]', box).addEventListener('click', () => clearFound());
  $('[data-release]', box).addEventListener('click', (e) => release(p.tracking_number, e.currentTarget));
  $('[data-move]', box).addEventListener('click', () => movePrompt(p));
  $('[data-edit]', box).addEventListener('click', () => openEdit(p));
}

// ======================================================================= vydanie
async function release(number, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = 'Vydávam…';
  const removed = await store.releaseParcel(number);
  if (!removed) return;
  clearFound();
  $('#q').value = '';
  state.query = '';
  renderList();
  toast(`Vydané: ${formatNumber(number)}`, '', {
    label: 'Späť',
    fn: async () => {
      const { _pending, _verified_at, server_updated_at, ...rest } = removed;
      const restored = await store.saveParcel(rest);
      showFound(restored, { verify: false, verifyState: 'pending', focus: false });
    },
  });
}

// ======================================================================= mapa: výber / presun
function onMapSelect(numbers) {
  if (numbers.length === 1) {
    const p = store.getParcel(numbers[0]);
    if (p) showFound(p, { focus: false });
    return;
  }
  const d = $('#cluster-dialog');
  const list = numbers.map((n) => store.getParcel(n)).filter(Boolean);
  const first = list[0];
  $('#cluster-title').textContent = first?.location === 'allegro' ? `Allegro polica (${list.length})` : `Sektor ${first?.sector} (${list.length})`;
  const ul = $('[data-cluster-list]', d);
  ul.innerHTML = list.map((p) => `<li><button type="button" class="prow" data-n="${esc(p.tracking_number)}"><span class="bar loc-${p.location}"></span><span class="num">${esc(formatNumber(p.tracking_number))}</span><span class="tag"></span><span class="where">${PACKAGE_TYPES[p.package_type]?.label}${p.note ? ` · ${esc(p.note)}` : ''}</span></button></li>`).join('');
  $$('.prow', ul).forEach((b) => b.addEventListener('click', () => { d.close(); showFound(store.getParcel(b.dataset.n), { focus: false }); }));
  d.showModal();
}

async function onMarkerMoved(number, pt) {
  const p = store.getParcel(number);
  if (!p) return;
  const loc = locate(pt, store.getZones());
  if (!loc) { toast('Toto miesto nie je v žiadnej zóne – poloha sa nezmenila.', 'error'); renderAll(); return; }
  if (loc.location === 'allegro') { toast('Na Allegro policu patria iba Allegro zásielky. Zapni Allegro v úprave zásielky.', 'error'); renderAll(); return; }
  const before = { location: p.location, sector: p.sector, x: p.x, y: p.y };
  const saved = await store.saveParcel({ ...p, location: loc.location, sector: loc.sector, x: loc.point[0], y: loc.point[1] });
  state.found = saved;
  renderAll();
  toast(`Presunuté: ${locText(saved)}`, '', {
    label: 'Späť',
    fn: async () => { const back = await store.saveParcel({ ...store.getParcel(number), ...before }); state.found = back; renderAll(); },
  });
}

async function movePrompt(p) {
  if (p.location === 'allegro') { openEdit(p); toast('Allegro zásielka je vždy na Allegro polici. Ak to nie je Allegro, vypni ho v úprave.'); return; }
  const loc = await requestPlacement(p.tracking_number, { allowAllegro: false });
  if (!loc) return;
  const saved = await store.saveParcel({ ...store.getParcel(p.tracking_number), location: loc.location, sector: loc.sector, x: loc.x, y: loc.y });
  showFound(saved, { verify: false, verifyState: 'pending', focus: false });
  toast(`Presunuté: ${locText(saved)}`);
}

// ======================================================================= výber miesta na mape
function requestPlacement(label, { allowAllegro = false } = {}) {
  if (state.place) state.place.resolve(null);
  if (state.quick) closeQuickBar();
  return new Promise((resolve) => {
    state.place = { label, resolve, preview: null, allowAllegro };
    map.setMode('place');
    $('#place-bar').hidden = false;
    $('#place-bar').dataset.kind = '';
    $('[data-place-text]').innerHTML = `Ťukni na miesto zásielky <b>${esc(formatNumber(label))}</b> – na policu, stôl alebo pred stôl.`;
    $('[data-place-confirm]').disabled = true;
    renderAll();
    map.fit();      // celé pracovisko na očiach – výber miesta jedným ťuknutím
    $('.map-viewport').focus({ preventScroll: true });
  });
}

function onPlaceTap(pt) {
  if (!state.place) return;
  const loc = locate(pt, store.getZones());
  const bar = $('#place-bar');
  if (!loc) {
    bar.dataset.kind = 'warn';
    $('[data-place-text]').textContent = 'Toto miesto nie je v žiadnej zóne. Ťukni na policu, stôl alebo priestor pred stolom.';
    return;
  }
  if (loc.location === 'allegro' && !state.place.allowAllegro) {
    bar.dataset.kind = 'warn';
    $('[data-place-text]').textContent = 'Allegro polica je iba pre Allegro zásielky – zapni prepínač Allegro vo formulári.';
    return;
  }
  bar.dataset.kind = '';
  const label = loc.location === 'shelf' ? loc.sector : loc.location === 'allegro' ? 'Allegro' : AREA_LABELS[loc.location];
  state.place.preview = { location: loc.location, sector: loc.sector, point: loc.point, label };
  map.setPreview(state.place.preview);
  const drag = loc.location === 'table' || loc.location === 'front';
  $('[data-place-text]').innerHTML = `Miesto: <b>${esc(loc.location === 'shelf' ? `Polica ${loc.sector}` : LOCATIONS[loc.location].label)}</b>${drag ? ' · bod môžeš doladiť potiahnutím' : ''}`;
  $('[data-place-confirm]').disabled = false;
}

function finishPlacement(result) {
  const pl = state.place;
  state.place = null;
  map.setMode('view');
  $('#place-bar').hidden = true;
  renderAll();
  pl?.resolve(result);
}
function cancelPlacement() { finishPlacement(null); }

function bindPlaceBar() {
  $('[data-place-cancel]').addEventListener('click', cancelPlacement);
  $('[data-place-confirm]').addEventListener('click', () => {
    const pv = state.place?.preview;
    if (!pv) return;
    finishPlacement({ location: pv.location, sector: pv.sector, x: pv.point[0], y: pv.point[1] });
  });
}

// ======================================================================= pridanie (rýchly postup)
// Postup: naskenuj / napíš číslo → ťukni na miesto na mape → hotovo (uloží sa hneď, bez potvrdzovania).
// Pri skenovaní sa po uložení skener sám otvorí na ďalšiu zásielku (sériové pridávanie).
let addNeedsConfirm = null;
const LAST_KEY = 'regal.lastPlace.v1';
const SIZE_KEY = 'regal.lastSize.v1';

function openAdd(prefill = '') {
  const d = $('#add-dialog');
  const f = $('#add-form');
  f.reset();
  f.number.value = prefill ? normalize(prefill) : '';
  addNeedsConfirm = null;
  setMsg($('[data-number-msg]'), '');
  d.showModal();
  if (prefill) validateAddNumber();
  setTimeout(() => f.number.focus({ preventScroll: true }), 50);
}

function setMsg(el, text, kind = '') { el.textContent = text; el.dataset.kind = kind; }

function validateAddNumber() {
  const f = $('#add-form');
  const raw = f.number.value;
  if (!raw.trim()) { setMsg($('[data-number-msg]'), ''); return null; }
  const rec = recognize(raw, { strict: false });
  if (!rec.ok) { setMsg($('[data-number-msg]'), rec.reason, 'error'); return null; }
  const ex = store.getParcel(rec.number);
  if (ex) setMsg($('[data-number-msg]'), `Už je v evidencii (${locText(ex)}). Ďalším krokom ju presunieš.`, 'warn');
  else if (rec.needsConfirm) setMsg($('[data-number-msg]'), 'Neznámy formát čísla – skontroluj ho. Potvrdíš ho stlačením Enter ešte raz.', 'warn');
  else setMsg($('[data-number-msg]'), rec.carrier ? `Rozpoznané: ${rec.carrier}` : '', 'ok');
  return rec;
}

function bindAddForm() {
  const f = $('#add-form');
  f.number.addEventListener('input', () => { addNeedsConfirm = null; validateAddNumber(); });
  $('[data-scan-add]').addEventListener('click', async () => {
    $('#add-dialog').close();
    startScanSeries();
  });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const rec = validateAddNumber();
    if (!rec) { f.number.focus(); if (!f.number.value.trim()) setMsg($('[data-number-msg]'), 'Zadaj alebo naskenuj číslo zásielky.', 'error'); return; }
    if (rec.needsConfirm && addNeedsConfirm !== rec.number) {
      addNeedsConfirm = rec.number;
      setMsg($('[data-number-msg]'), `Číslo ${rec.number} nemá známy formát. Ak je správne, stlač Enter ešte raz.`, 'warn');
      return;
    }
    $('#add-dialog').close();
    quickAdd(rec.number);
  });
  bindQuickBar();
}

/** Sériové skenovanie: skener → miesto → skener → … kým ho používateľ nezavrie. */
async function startScanSeries() {
  state.series = { count: 0 };
  scanNextInSeries();
}

async function scanNextInSeries() {
  if (!state.series) return;
  const c = state.series.count;
  const slotMsg = state.series.slotMsg;
  state.series.slotMsg = null;
  const n = await scanner.scan(slotMsg ? `✓ ${slotMsg} · ďalšia zásielka` : c ? `Ďalšia zásielka · uložené ${c}` : 'Naskenuj zásielku', { ignore: state.series.saved || [] });
  if (n === MANUAL) { state.series = null; openAdd(); return; }
  if (!n) {
    if (c) toast(`Hotovo – pridané zásielky: ${c}`);
    state.series = null;
    return;
  }
  quickAdd(n, { fromScan: true });
}

function lastPlace() {
  try { return JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch { return null; }
}

function quickAdd(number, { fromScan = false } = {}) {
  if (state.place) finishPlacement(null);
  const existing = store.getParcel(number);
  state.quick = { number, fromScan, existing };
  const bar = $('#quick-bar');
  $('[data-qb-number]', bar).textContent = formatNumber(number);
  $('[data-qb-sub]', bar).textContent = existing
    ? `Už je v evidencii (${locText(existing)}) – ťukni na nové miesto`
    : 'Ťukni na miesto na mape';
  bar.querySelector(`input[name="qb-type"][value="${existing?.package_type || 'box'}"]`).checked = true;
  let lastSize = 'm';
  try { lastSize = localStorage.getItem(SIZE_KEY) || 'm'; } catch { /* nevadí */ }
  const sz = existing?.size || (['s', 'm', 'l'].includes(lastSize) ? lastSize : 'm');
  bar.querySelector(`input[name="qb-size"][value="${sz}"]`).checked = true;
  const note = $('[data-qb-note]', bar);
  note.value = existing?.note || '';
  note.hidden = !note.value;
  const last = lastPlace();
  const lastBtn = $('[data-qb-last]', bar);
  lastBtn.hidden = !last;
  if (last) lastBtn.textContent = `Ako minule: ${last.location === 'shelf' ? last.sector : LOCATIONS[last.location].short}`;
  bar.hidden = false;
  clearFound(false);
  map.setMode('place');
  renderAll();
  map.fit();
}

function quickData() {
  const bar = $('#quick-bar');
  return {
    tracking_number: state.quick.number,
    package_type: bar.querySelector('input[name="qb-type"]:checked')?.value || 'box',   // predvolená „Krabica“
    size: bar.querySelector('input[name="qb-size"]:checked')?.value || 'm',
    note: $('[data-qb-note]', bar).value,
  };
}

async function quickSave(loc) {
  const q = state.quick;
  if (!q) return;
  const before = q.existing ? { ...q.existing } : null;
  const saved = await store.saveParcel({ ...quickData(), ...loc });
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ location: saved.location, sector: saved.sector, x: saved.x, y: saved.y })); } catch { /* nevadí */ }
  try { if (saved.size) localStorage.setItem(SIZE_KEY, saved.size); } catch { /* nevadí */ }
  closeQuickBar();
  if (state.series) { state.series.count++; (state.series.saved ||= []).push(saved.tracking_number); }
  state.selected = saved.tracking_number;
  renderAll();
  if (saved.slot && !(before && before.location === saved.location)) {
    if (state.series) state.series.slotMsg = `Napíš na balík ${INK[saved.location]} č. ${saved.slot}`;
    toast(`Napíš na balík ${INK[saved.location]}: ${saved.slot}`, `slot-${saved.location}`);
  }
  toast(`Uložené: ${formatNumber(saved.tracking_number)} · ${locText(saved)}`, '', {
    label: 'Späť',
    fn: async () => {
      if (before) {
        const { _pending, _verified_at, server_updated_at, ...rest } = before;
        await store.saveParcel({ ...rest });
      } else {
        await store.releaseParcel(saved.tracking_number);
      }
      if (state.series && state.series.count) state.series.count--;
      toast('Vrátené späť.');
    },
  });
  if (q.fromScan && state.series) setTimeout(scanNextInSeries, 350);   // ďalšia zásielka v sérii
  else showFound(saved, { verify: false, verifyState: 'pending', focus: false });
}

function closeQuickBar() {
  state.quick = null;
  $('#quick-bar').hidden = true;
  if (map.mode === 'place' && !state.place) map.setMode('view');
}

function onQuickTap(pt) {
  const loc = locate(pt, store.getZones());
  const sub = $('[data-qb-sub]');
  if (!loc) { sub.textContent = 'Mimo zón – ťukni na policu, stôl alebo priestor pred stolom.'; sub.dataset.kind = 'warn'; return; }
  sub.dataset.kind = '';
  quickSave({ location: loc.location, sector: loc.sector, x: loc.point[0], y: loc.point[1] });
}

function bindQuickBar() {
  const bar = $('#quick-bar');
  $('[data-qb-cancel]', bar).addEventListener('click', () => {
    const series = state.series;
    closeQuickBar();
    renderAll();
    toast('Zásielka nebola uložená.');
    if (series) { state.series = series; setTimeout(scanNextInSeries, 200); }
  });
  $('[data-qb-allegro]', bar).addEventListener('click', () => quickSave({ location: 'allegro', sector: null, x: null, y: null }));
  $$('[data-qb-floor]', bar).forEach((b) => b.addEventListener('click', () => {
    if (state.quick) quickSave(floorPlace(state.quick.number, b.dataset.qbFloor));
  }));
  $('[data-qb-last]', bar).addEventListener('click', () => {
    const l = lastPlace();
    if (!l) return;
    // na stole / pred stolom kúsok vedľa, aby sa body neprekrývali
    const jitter = l.location === 'table' || l.location === 'front' ? 0.025 : 0;
    quickSave({ ...l, x: l.x == null ? null : Math.min(0.99, l.x + jitter), y: l.y });
  });
  $('[data-qb-note-toggle]', bar).addEventListener('click', () => {
    const n = $('[data-qb-note]', bar);
    n.hidden = false; n.focus();
  });
}

function afterSave(saved) {
  showFound(saved, { verify: false, verifyState: 'pending', focus: false });
}

// rýchle pridanie aj ručnou čítačkou čiarových kódov (USB/Bluetooth „klávesnica“) mimo políčok:
// rýchly sled znakov ukončený Enterom → existujúca zásielka sa nájde, nová sa začne pridávať
let wedge = { buf: '', last: 0 };
document.addEventListener('keydown', (e) => {
  if (isTyping(e.target) || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const now = performance.now();
  if (now - wedge.last > 80) wedge.buf = '';
  wedge.last = now;
  if (e.key === 'Enter') {
    const raw = wedge.buf; wedge.buf = '';
    if (raw.length < 6) return;
    const rec = recognize(raw, { strict: true });
    if (!rec.ok) { toast(`Načítaný kód nie je číslo zásielky (${raw.slice(0, 30)}).`, 'error'); return; }
    e.preventDefault();
    if (store.getParcel(rec.number)) { $('#q').value = rec.number; runSearch(rec.number); }
    else quickAdd(rec.number);
    return;
  }
  if (e.key.length === 1) wedge.buf += e.key;
});

// ======================================================================= úprava
function openEdit(p) {
  const f = $('#edit-form');
  f.dataset.n = p.tracking_number;
  f.number.value = p.tracking_number;
  f.package_type.value = p.package_type || 'box';
  f.size.value = p.size || 'm';
  f.allegro.checked = p.location === 'allegro';
  f.note.value = p.note || '';
  setMsg($('[data-edit-msg]'), '');
  $('#edit-dialog').showModal();
}

function bindEditForm() {
  const f = $('#edit-form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const old = store.getParcel(f.dataset.n);
    if (!old) { $('#edit-dialog').close(); return; }
    const rec = recognize(f.number.value, { strict: false });
    if (!rec.ok) { setMsg($('[data-edit-msg]'), rec.reason, 'error'); return; }
    if (rec.number !== old.tracking_number && store.getParcel(rec.number)) {
      setMsg($('[data-edit-msg]'), 'Zásielka s týmto číslom už existuje.', 'error'); return;
    }
    $('#edit-dialog').close();
    let patch = { package_type: f.package_type.value || 'box', size: f.size.value || 'm', note: f.note.value };
    if (f.allegro.checked && old.location !== 'allegro') patch = { ...patch, location: 'allegro', sector: null, x: null, y: null };
    if (!f.allegro.checked && old.location === 'allegro') {
      const loc = await requestPlacement(rec.number, { allowAllegro: false });
      if (!loc) { toast('Zmena zrušená.'); return; }
      patch = { ...patch, ...loc };
    }
    let saved;
    if (rec.number !== old.tracking_number) {
      // oprava čísla = nový záznam + starý sa odstráni
      const { id, _pending, _verified_at, server_updated_at, created_at, ...rest } = old;
      saved = await store.saveParcel({ ...rest, ...patch, tracking_number: rec.number });
      await store.releaseParcel(old.tracking_number);
    } else {
      saved = await store.saveParcel({ ...old, ...patch });
    }
    showFound(saved, { verify: false, verifyState: 'pending', focus: false });
    toast('Zmeny sú uložené.');
  });
}

// ======================================================================= synchronizácia – stav
function renderSync(st) {
  const pill = $('#sync-pill');
  pill.dataset.state = st.state;
  const pending = st.pending ? ` · ${st.pending} čaká` : '';
  const text = {
    idle: 'Pripravené',
    ok: `Synchronizované ${st.lastSync ? timeFmt.format(new Date(st.lastSync)) : ''}${pending}`,
    syncing: 'Synchronizujem…',
    offline: `Offline${pending}`,
    error: `Chyba synchronizácie${pending}`,
    signed_out: 'Prihlásiť sa',
    no_config: 'Nastaviť pripojenie',
  }[st.state] || '';
  $('.txt', pill).textContent = text;
  const ruSync = $('[data-ru-sync]'); if (ruSync) ruSync.textContent = text;
  if (st.state === 'ok' && today.delivered == null && !today.loading) loadTodayEvents();
  $('.txt-short', pill).textContent = {
    ok: st.lastSync ? timeFmt.format(new Date(st.lastSync)) : 'OK', syncing: '…', offline: 'Offline', error: 'Chyba',
    signed_out: 'Prihlásiť', no_config: 'Nastaviť', idle: '',
  }[st.state] + (st.pending && st.state !== 'signed_out' ? ` · ${st.pending}` : '');
  pill.title = st.message || text;
  if (st.failed?.length) pill.title += ` · ${st.failed.length} zmien sa nepodarilo uložiť`;
}

function onSyncPill() {
  const st = store.getStatus();
  if (st.state === 'no_config') return openSetup();
  if (st.state === 'signed_out') return openLogin();
  if (st.state === 'error' || st.state === 'offline') { toast(st.message || 'Skúšam znova…'); store.syncNow(); return; }
  openSettings();
}

// ======================================================================= prihlásenie a pripojenie
function openLogin() {
  if (!getConfig().supabaseUrl) return openSetup();
  setMsg($('[data-login-msg]'), '');
  const d = $('#login-dialog');
  if (!d.open) d.showModal();
}

function bindLogin() {
  const f = $('#login-form');
  const go = async (mode) => {
    const email = f.email.value.trim(), password = f.password.value;
    if (!email || password.length < 6) { setMsg($('[data-login-msg]'), 'Zadaj e-mail a heslo (aspoň 6 znakov).', 'error'); return; }
    setMsg($('[data-login-msg]'), mode === 'in' ? 'Prihlasujem…' : 'Vytváram účet…');
    try {
      if (mode === 'in') await auth.signIn(email, password);
      else {
        const r = await auth.signUp(email, password);
        if (r.needsConfirmation) { setMsg($('[data-login-msg]'), 'Účet je vytvorený. Potvrď ho odkazom z e-mailu a potom sa prihlás.', 'ok'); return; }
      }
      $('#login-dialog').close();
      f.reset();
      toast('Prihlásené. Synchronizujem zásielky.');
      store.syncNow({ full: true });
    } catch (e) { setMsg($('[data-login-msg]'), e.message, 'error'); }
  };
  f.addEventListener('submit', (e) => { e.preventDefault(); go('in'); });
  $('[data-signup]').addEventListener('click', () => go('up'));
}

function openSetup() {
  const f = $('#setup-form');
  const c = getConfig();
  f.url.value = c.supabaseUrl; f.key.value = c.supabaseAnonKey;
  setMsg($('[data-setup-msg]'), '');
  $('#setup-dialog').showModal();
}

function bindSetup() {
  $('#setup-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      saveConfig({ supabaseUrl: f.url.value, supabaseAnonKey: f.key.value });
      $('#setup-dialog').close();
      toast('Pripojenie je uložené.');
      if (!auth.getSession()) openLogin(); else store.syncNow({ full: true });
    } catch (err) { setMsg($('[data-setup-msg]'), err.message, 'error'); }
  });
}

// ======================================================================= nastavenia
async function openSettings() {
  const d = $('#settings-dialog');
  const box = $('[data-settings]', d);
  const st = store.getStatus();
  const user = auth.getUser();
  const fmts = getCustomFormats();
  const cam = await cameraPermissionState();
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  box.innerHTML = `
    <section class="set-sec">
      <h3>Účet</h3>
      ${user ? `<p>Prihlásený ako <b>${esc(user.email)}</b>.</p>
        <div class="set-row"><button type="button" class="btn" data-s="logout">Odhlásiť sa</button></div>`
      : `<p>Nie si prihlásený – zásielky sa ukladajú iba v tomto zariadení a odošlú sa po prihlásení.</p>
        <div class="set-row"><button type="button" class="btn primary" data-s="login">Prihlásiť sa</button></div>`}
    </section>
    <section class="set-sec">
      <h3>Synchronizácia</h3>
      <p>${esc(st.message || (st.lastSync ? `Naposledy ${timeFmt.format(new Date(st.lastSync))}.` : 'Ešte neprebehla.'))}
      ${st.pending ? ` Čakajúce zmeny: <b>${st.pending}</b>.` : ''}</p>
      ${st.failed?.length ? `<p class="warn-text">Tieto zmeny server odmietol:</p><ul class="failed">${st.failed.map((o) => `<li><span><b>${esc(o.number || o.type)}</b> – ${esc(o.error || '')}</span><button type="button" class="btn small ghost" data-discard="${o.seq}">Zahodiť</button></li>`).join('')}</ul>
        <div class="set-row"><button type="button" class="btn small" data-s="retry-failed">Skúsiť znova</button></div>` : ''}
      <div class="set-row"><button type="button" class="btn" data-s="sync">Synchronizovať teraz</button></div>
    </section>
    ${ADMIN ? `<section class="set-sec">
      <h3>Pracovisko a mapa</h3>
      <p>Nahraj fotku miesta s policami a stolom a potom nastav zóny a sektory tak, aby sedeli s fotkou.</p>
      <div class="set-row">
        <button type="button" class="btn" data-s="photo">${store.getPhotoUrl() ? 'Vymeniť fotku pracoviska' : 'Nahrať fotku pracoviska'}</button>
        <button type="button" class="btn" data-s="calibrate">Upraviť zóny a sektory</button>
        <button type="button" class="btn" data-s="video">Sken pracoviska z videa</button>
      </div>
    </section>
` : ''}
    <section class="set-sec">
      <h3>Podanie na Balíkovo</h3>
      <p>Zákazník prinesie balík na odoslanie: naskenuj ho mobilom a rozšírenie Regál na počítači vpíše číslo na Balíkove do „Príjem od zákazníka“.</p>
      <div class="set-row"><button type="button" class="btn" data-s="submit-scan">Skenovať podanie</button></div>
    </section>
    <section class="set-sec">
      <h3>Štítok pre zásielku</h3>
      <p>Keď kód zásielky nejde naskenovať: na mobile ťukni hore na ikonu tlačiarne a odfoť etiketu. Na počítači ho vytlačí program <b>Regál – tlač štítkov</b> (ikona tlačiarne pri hodinách, Brother QL-700, štítok 62 × 20 mm).</p>
    </section>
    <section class="set-sec">
      <h3>Denný prehľad</h3>
      <p>Čo prišlo od kuriérov, čo si vydal (aj hotovosť z dobierok) a čo sa podalo – po dňoch. Zapisuje ho rozšírenie Regál na počítači.</p>
      <div class="set-row"><button type="button" class="btn" data-s="prehlad">Otvoriť denný prehľad</button><button type="button" class="btn" data-s="prijem">Dnešný príjem</button><button type="button" class="btn" data-s="navod">Návod</button></div>
    </section>
    <section class="set-sec">
      <h3>Skener (príjem SPS)</h3>
      <p>Na policiach naskenuj štítok police a potom balíky. Pri počítači pripoj skener cez USB a načítaj ich do Regálu.</p>
      <div class="set-row">
        ${serialSupported() ? '<button type="button" class="btn" data-s="scanner-import">Načítať zo skenera</button>' : '<span class="muted">Načítanie zo skenera funguje v Edge alebo Chrome na počítači.</span>'}
        <a class="btn" href="stitky.html" target="_blank" rel="noopener">Štítky políc na tlač</a>
      </div>
    </section>
    <section class="set-sec">
      <h3>Import a záloha</h3>
      <p>Súbor z tlačidla „Export“ starej aplikácie (JSON alebo CSV) sa pred uložením zobrazí v náhľade.</p>
      <div class="set-row">
        <button type="button" class="btn" data-s="import">Import zo súboru</button>
        <button type="button" class="btn" data-s="export">Stiahnuť zálohu (JSON)</button>
      </div>
    </section>
    <section class="set-sec">
      <h3>Formáty čísel zásielok</h3>
      <p>Skener prijíma Packeta, poštové (napr. RR123456789SK), DPD, GLS, UPS a 10-miestne čísla. Ak tvoj dopravca používa iný tvar (napr. Balíkovo), pridaj ho ako regulárny výraz – napríklad <code>BK\\d{9}</code>.</p>
      <ul class="fmt-list">${fmts.map((f, i) => `<li><span><b>${esc(f.name)}</b> <code>${esc(f.pattern)}</code></span><button type="button" class="btn small ghost" data-fmt-del="${i}">Odstrániť</button></li>`).join('') || '<li class="muted">Žiadne vlastné formáty.</li>'}</ul>
      <div class="fmt-add">
        <input data-fmt-name placeholder="Názov (napr. Balíkovo)" aria-label="Názov formátu">
        <input data-fmt-pattern placeholder="Vzor, napr. BK\\d{9}" aria-label="Regulárny výraz">
        <button type="button" class="btn small" data-s="fmt-add">Pridať</button>
      </div>
    </section>
    <section class="set-sec">
      <h3>Aplikácia a fotoaparát</h3>
      <p>Fotoaparát: ${cam === 'granted' ? 'povolený' : cam === 'denied' ? '<b>zakázaný</b> – povoľ ho v nastaveniach prehliadača' : 'povolenie sa vypýta pri prvom skenovaní'}.
      ${standalone ? ' Aplikácia beží nainštalovaná.' : ''}</p>
      <div class="set-row">
        ${!standalone && (deferredInstall || isIos) ? '<button type="button" class="btn primary" data-s="install">Nainštalovať na plochu</button>' : ''}
        <button type="button" class="btn" data-s="update">Skontrolovať aktualizáciu</button>
        <button type="button" class="btn" data-s="setup">Pripojenie k databáze</button>
        <button type="button" class="btn ghost" data-s="wipe">Vymazať dáta v tomto zariadení</button>
      </div>
      <p class="version">Regál ${APP_VERSION}${getConfig().supabaseUrl ? ` · ${esc(new URL(getConfig().supabaseUrl).host)}` : ''}</p>
    </section>`;

  $$('input[name="slotmode"]', box).forEach((r) => r.addEventListener('change', () => {
    store.setSlotMode(r.value);
    localStorage.setItem(SLOT_MODE_KEY, r.value);
    toast(r.value === 'now' ? 'Čísla sa budú prideľovať hneď pri ukladaní.' : 'Čísla pridelíš naraz tlačidlom „Očíslovať stôl“.');
  }));
  box.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.discard) { await store.discardFailed(Number(b.dataset.discard)); openSettings(); return; }
    if (b.dataset.fmtDel !== undefined) {
      const list = getCustomFormats(); list.splice(Number(b.dataset.fmtDel), 1); saveCustomFormats(list); openSettings(); return;
    }
    const a = b.dataset.s;
    if (a === 'logout') { await auth.signOut(); d.close(); toast('Odhlásené. Neodoslané zmeny zostávajú v zariadení.'); renderSync(store.getStatus()); }
    if (a === 'login') { d.close(); openLogin(); }
    if (a === 'sync') { await store.syncNow({ full: true }); openSettings(); }
    if (a === 'retry-failed') { await store.retryFailed(); openSettings(); }
    if (a === 'photo') { pickPhoto(); }
    if (a === 'calibrate') { d.close(); startCalibration(); }
    if (a === 'video') { d.close(); workshop.open(); }
    if (a === 'import') $('[data-import-file]').click();
    if (a === 'scanner-import') { d.close(); openScanImport(); }
    if (a === 'submit-scan') { d.close(); startSubmitScan(); }
    if (a === 'prehlad') { d.close(); showView('prehlad'); }
    if (a === 'prijem' || a === 'navod') { d.close(); showView(a); }
    if (a === 'numbering') { d.close(); openNumbering(); }
    if (a === 'export') exportBackup();
    if (a === 'fmt-add') {
      const name = $('[data-fmt-name]', box).value.trim(), pattern = $('[data-fmt-pattern]', box).value.trim();
      if (!pattern) return;
      try { saveCustomFormats([...getCustomFormats(), { name: name || 'Vlastný formát', pattern }]); openSettings(); }
      catch { toast('Vzor nie je platný regulárny výraz.', 'error'); }
    }
    if (a === 'install') {
      d.close(); installApp();
    }
    if (a === 'update') checkForUpdate(true);
    if (a === 'setup') { d.close(); openSetup(); }
    if (a === 'wipe') {
      const pend = store.getStatus().pending;
      if (confirm(`Vymazať zásielky, fotku a frontu zmien v TOMTO zariadení?${pend ? ` POZOR: ${pend} zmien ešte nebolo odoslaných a stratia sa.` : ''} Databáza sa nezmení.`)) {
        await store.wipeLocalData(); d.close(); toast('Lokálne dáta sú vymazané.'); store.syncNow({ full: true });
      }
    }
  };
  if (!d.open) d.showModal();
}

function pickPhoto() {
  if (!auth.getSession()) { toast('Na nahratie fotky sa prihlás – fotka sa synchronizuje medzi zariadeniami.', 'error'); openLogin(); return; }
  $('[data-photo-file]').click();
}

function bindSettingsFiles() {
  $('[data-photo-file]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const s = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
      await store.setWorkspacePhoto(blob, c.width, c.height);
      $('#settings-dialog').close();
      toast('Fotka je uložená. Teraz nastav zóny, aby sedeli s fotkou.');
      startCalibration();
    } catch (err) { toast(`Fotku sa nepodarilo spracovať: ${err.message}`, 'error'); }
  });

  $('[data-import-file]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const d = $('#import-dialog');
    const body = $('[data-import-body]', d);
    try {
      const res = await parseImportFile(file);
      const conflicts = res.ok.filter((p) => store.getParcel(p.tracking_number)).length;
      body.innerHTML = `
        <div class="imp-sum"><div><b>${res.ok.length}</b>pripravených</div><div><b>${conflicts}</b>už v evidencii (prepíšu sa)</div><div><b>${res.problems.length}</b>preskočených</div></div>
        ${res.problems.length ? `<p class="muted">Preskočené riadky:</p><ol class="imp-problems">${res.problems.slice(0, 200).map((p) => `<li>riadok ${p.row}: ${esc(p.reason)}</li>`).join('')}</ol>` : ''}
        <p class="hint">Zásielky z importu sa zaradia na synchronizáciu rovnako ako ručne pridané.</p>
        <div class="actions"><button type="button" class="btn primary wide" data-imp-go ${res.ok.length ? '' : 'disabled'}>Importovať ${res.ok.length} zásielok</button></div>`;
      $('[data-imp-go]', body).addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        for (const p of res.ok) await store.saveParcel(p);
        d.close(); $('#settings-dialog').close();
        toast(`Importované: ${res.ok.length}`);
      });
    } catch (err) {
      body.innerHTML = `<p class="error-text">Súbor sa nepodarilo prečítať: ${esc(err.message)}</p>`;
    }
    d.showModal();
  });
}

async function exportBackup() {
  const data = await store.exportJson();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `regal-zaloha-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ======================================================================= kalibrácia zón
function startCalibration(active = 'A') {
  if (state.place) cancelPlacement();
  clearFound(false);
  state.calibGroup = active;
  map.setMode('calibrate', { zones: store.getZones(), active });
  $('#calib-bar').hidden = false;
  $('#no-photo').hidden = true;
  $('#result').hidden = true;
  map.fit();
  renderCalibBar();
}

function renderCalibBar() {
  const names = ['table', 'front', 'allegro', ...Object.keys(SHELF_GROUPS)];
  const label = (n) => SHELF_GROUPS[n] ? n : n === 'table' ? 'Stôl' : n === 'front' ? 'Pred stolom' : 'Allegro';
  $('[data-calib-groups]').innerHTML = names.map((n) => `<button type="button" data-g="${n}" aria-pressed="${state.calibGroup === n}">${label(n)}</button>`).join('');
  $$('[data-calib-groups] button').forEach((b) => b.addEventListener('click', () => { state.calibGroup = b.dataset.g; map.setActiveGroup(b.dataset.g); renderCalibBar(); }));
  const isShelf = Boolean(SHELF_GROUPS[state.calibGroup]);
  $('#calib-bar .ab-text').innerHTML = isShelf
    ? `<b>Polica ${state.calibGroup}</b> · potiahni rohy na kraje police, celú policu posunieš potiahnutím jej stredu.`
    : `<b>${{ table: 'Stôl', front: 'Pred stolom', allegro: 'Allegro' }[state.calibGroup]}</b> · potiahni stred na presun, rohy a biele úchyty na okrajoch zónu natiahnu.`;
  const g = map.getCalibration()?.groups[state.calibGroup];
  const dirBtn = $('[data-calib-dir]'), revBtn = $('[data-calib-reverse]');
  dirBtn.hidden = revBtn.hidden = !isShelf;
  if (isShelf && g) {
    dirBtn.textContent = g.dir === 'v' ? 'Sektory pod sebou' : 'Sektory vedľa seba';
    const n = SHELF_GROUPS[state.calibGroup];
    revBtn.textContent = g.reverse ? `Poradie ${n}→1` : `Poradie 1→${n}`;
  }
}

function bindCalibBar() {
  $('[data-calib-dir]').addEventListener('click', () => {
    const z = map.getCalibration(); const g = z.groups[state.calibGroup];
    g.dir = g.dir === 'v' ? 'h' : 'v'; map.render(); renderCalibBar();
  });
  $('[data-calib-reverse]').addEventListener('click', () => {
    const z = map.getCalibration(); const g = z.groups[state.calibGroup];
    g.reverse = !g.reverse; map.render(); renderCalibBar();
  });
  $('[data-calib-reset]').addEventListener('click', () => {
    if (!confirm('Vrátiť všetky zóny na predvolené rozloženie?')) return;
    map.setMode('calibrate', { zones: defaultZones(), active: state.calibGroup });
    renderCalibBar();
  });
  $('[data-calib-cancel]').addEventListener('click', endCalibration);
  $('[data-calib-save]').addEventListener('click', async () => {
    const before = store.getZones();
    const after = map.getCalibration();
    await store.setWorkspaceZones(after);
    // zásielky na stole a pred stolom sa posunú spolu so zónou (rovnaká relatívna poloha)
    let moved = 0;
    for (const p of store.allParcels()) {
      if (p.location !== 'table' && p.location !== 'front') continue;
      const a = bbox(before.groups[p.location].quad), b = bbox(after.groups[p.location].quad);
      if (a.join() === b.join() || p.x == null) continue;
      const u = Math.min(1, Math.max(0, (p.x - a[0]) / (a[2] - a[0] || 1)));
      const v = Math.min(1, Math.max(0, (p.y - a[1]) / (a[3] - a[1] || 1)));
      await store.saveParcel({ ...p, x: b[0] + u * (b[2] - b[0]), y: b[1] + v * (b[3] - b[1]) });
      moved++;
    }
    endCalibration();
    toast(moved ? `Zóny sú uložené. Zásielky na stole a pred stolom (${moved}) sa posunuli so zónou.` : 'Zóny sú uložené.');
  });
}

function bbox(q) {
  const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function endCalibration() {
  map.setMode('view');
  $('#calib-bar').hidden = true;
  renderAll();
}

// ======================================================================= podanie na Balíkovo (mobil → počítač)
// Zákazník prinesie balík na odoslanie: číslo naskenuješ mobilom a rozšírenie Regál ho na počítači
// vpíše na Balíkove do „Príjem od zákazníka“.
let submitSeries = null;

async function startSubmitScan() {
  submitSeries = { sent: [], last: null };
  submitNext();
}

async function submitNext() {
  if (!submitSeries) return;
  const { sent, last, err } = submitSeries;
  const title = err || (last ? `✓ ${formatNumber(last)} je v počítači · ďalšia zásielka` : 'Podanie na Balíkovo · naskenuj zásielku zákazníka');
  submitSeries.err = null;
  const n = await scanner.scan(title, { ignore: sent });
  if (n === MANUAL) {
    const raw = window.prompt('Číslo zásielky na podanie:');
    if (raw) {
      const rec = recognize(raw, { strict: false });
      if (rec.ok) await sendSubmit(rec.number);
      else toast(rec.reason, 'error');
    }
    return submitNext();
  }
  if (!n) {
    if (sent.length) toast(`Podanie: do počítača odoslané ${sent.length} ${sent.length === 1 ? 'číslo' : sent.length < 5 ? 'čísla' : 'čísel'}`);
    submitSeries = null;
    return;
  }
  await sendSubmit(n);
  submitNext();
}

async function sendSubmit(number) {
  try {
    await apiRequest('/rest/v1/regal_submit_queue', { method: 'POST', body: { tracking_number: number }, headers: { Prefer: 'return=minimal' }, responseType: 'none' });
    if (submitSeries) { submitSeries.sent.push(number); submitSeries.last = number; }
    navigator.vibrate?.([40, 60, 40]);
  } catch (e) {
    if (submitSeries) { submitSeries.last = null; submitSeries.err = `⚠ ${formatNumber(number)} neodoslané – skús znova`; }
    toast(`Číslo ${formatNumber(number)} sa nepodarilo poslať do počítača: ${e.message}`, 'error');
  }
}

// ======================================================================= štítok pre zásielku (kód nejde naskenovať)
// Odfotíš etiketu → Regál prečíta číslo → na počítači sa v okne „Regál – tlač štítkov“ sám vytlačí nový štítok.
let labelRun = 0;
function labelStart(msg = '', kind = '') {
  const body = $('[data-label-body]');
  body.innerHTML = `${msg ? `<p class="label-msg ${kind}" role="status">${msg}</p>` : ''}
    <p class="hint">Keď sa kód zásielky nedá naskenovať: odfoť etiketu (zblízka, aby bolo vidno kód aj číslo pod ním). Na počítači sa sám vytlačí nový štítok – nalep ho vedľa pôvodného.</p>
    <label class="btn primary big file-btn label-shot">Odfotiť etiketu<input type="file" accept="image/*" capture="environment" data-label-file></label>
    <details class="label-manual"><summary>Napísať číslo ručne</summary>
      <form data-label-manual novalidate><input name="n" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Číslo zásielky" enterkeyhint="go">
      <button type="submit" class="btn">Vytlačiť</button></form></details>`;
  $('[data-label-file]', body).addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) labelFromPhoto(f); });
  $('[data-label-manual]', body).addEventListener('submit', (e) => {
    e.preventDefault();
    const rec = recognize(e.target.n.value, { strict: false });
    if (!rec.ok) { toast(rec.reason, 'error'); return; }
    labelPrint(rec.number, 'manual');
  });
}
function openLabel() {
  labelRun++;
  labelStart();
  const d = $('#label-dialog');
  if (!d.open) d.showModal();
}
async function labelFromPhoto(file) {
  const run = ++labelRun;
  const body = $('[data-label-body]');
  body.innerHTML = '<p class="label-msg busy" role="status" data-label-stage>Čítam kód z fotky…</p>';
  let res;
  try {
    res = await readLabelPhoto(file, (stage) => {
      const el = $('[data-label-stage]', body);
      if (el && stage === 'text') el.textContent = 'Kód sa nedá prečítať – čítam číslo z textu… (prvýkrát to chvíľu trvá)';
    });
  } catch (e) {
    if (run === labelRun) labelStart(`⚠ ${esc(e.message || e)}`, 'error');
    return;
  }
  if (run !== labelRun) return;
  if (!res.number) { labelStart('⚠ Na fotke som číslo zásielky nenašiel. Odfoť etiketu zblízka a ostro, alebo napíš číslo ručne.', 'error'); return; }
  if (res.sure) { labelPrint(res.number, res.source); return; }
  // neisté (čítané z textu): ukáž na kontrolu, dá sa opraviť
  body.innerHTML = `<p class="label-msg">Prečítal som číslo z textu – skontroluj ho:</p>
    <form data-label-confirm novalidate>
      <input name="n" class="label-num" value="${esc(res.number)}" autocomplete="off" autocapitalize="characters" spellcheck="false">
      ${res.others.length ? `<p class="hint">Na fotke boli aj: ${res.others.map((n) => `<button type="button" class="link" data-other="${esc(n)}">${esc(formatNumber(n))}</button>`).join(', ')}</p>` : ''}
      <div class="actions split"><button type="button" class="btn" data-again>Odfotiť znova</button><button type="submit" class="btn primary">Vytlačiť</button></div>
    </form>`;
  $$('[data-other]', body).forEach((b) => b.addEventListener('click', () => { $('[name=n]', body).value = b.dataset.other; }));
  $('[data-again]', body).addEventListener('click', () => labelStart());
  $('[data-label-confirm]', body).addEventListener('submit', (e) => {
    e.preventDefault();
    const rec = recognize(e.target.n.value, { strict: false });
    if (!rec.ok) { toast(rec.reason, 'error'); return; }
    labelPrint(rec.number, 'text');
  });
}
async function labelPrint(number, source) {
  const run = ++labelRun;
  const body = $('[data-label-body]');
  body.innerHTML = `<p class="label-msg busy" role="status">Posielam na tlač <b>${esc(formatNumber(number))}</b>…</p>`;
  let job;
  try { job = await queueLabel(number, source); } catch (e) {
    const why = e.kind === 'schema' ? 'v databáze Regálu ešte chýba tabuľka na tlač štítkov (regal_print_queue) – treba ju raz pridať v Supabase.' : e.message;
    if (run === labelRun) labelStart(`⚠ Štítok ${esc(formatNumber(number))} sa nepodarilo poslať: ${esc(why)}`, 'error');
    return;
  }
  if (run !== labelRun || !job) return;
  const status = $('.label-msg', body);
  if (status) status.innerHTML = `Čakám, kým počítač vytlačí <b>${esc(formatNumber(number))}</b>…`;
  let done = await waitPrinted(job.id, 20000, () => run !== labelRun);
  if (run !== labelRun) return;
  if (!done) {
    if (status) status.innerHTML = `Štítok <b>${esc(formatNumber(number))}</b> čaká na tlač. Na počítači musí byť otvorené okno <b>Regál – tlač štítkov</b> – keď ho otvoríš, vytlačí sa.`;
    done = await waitPrinted(job.id, 120000, () => run !== labelRun);
    if (run !== labelRun) return;
  }
  if (done) {
    navigator.vibrate?.([40, 60, 40]);
    labelStart(`✓ Vytlačené: <b>${esc(formatNumber(number))}</b> – nalep štítok vedľa pôvodného.`, 'ok');
  } else labelStart(`Štítok <b>${esc(formatNumber(number))}</b> ešte čaká na tlač – vytlačí sa, keď na počítači otvoríš okno Regál – tlač štítkov (do 10 minút).`, 'warn');
}

// ======================================================================= načítanie zo skenera (USB, Opticon)
// Postup pri policiach: štítok police (REGAL-A1…) → balíky → ďalší štítok → … → pripojiť skener → Načítať.
const SI = { plan: null, scans: null, port: null, busy: false };

function initScannerImport() {
  if (!serialSupported()) return;   // mobil / Firefox / Safari – bez prístupu k USB portom
  const btn = $('#scanner-import-btn');
  btn.hidden = false;
  btn.addEventListener('click', () => openScanImport());
  // skener pripojený k počítaču (už raz povolený) → ponuka na načítanie
  navigator.serial.addEventListener?.('connect', (e) => {
    if (e.target?.getInfo?.().usbVendorId !== OPTICON_VID) return;
    if ($('#scanimport-dialog').open) return;
    toast('Skener je pripojený.', '', { label: 'Načítať', fn: () => openScanImport(true) });
  });
}

function siBody() { return $('[data-si-body]'); }

function openScanImport(autoStart = false) {
  const d = $('#scanimport-dialog');
  SI.plan = null; SI.scans = null;
  siBody().innerHTML = `
    <ol class="si-steps">
      <li>Pri policiach naskenuj <b>štítok police</b> (napr. A1) a potom <b>balíky</b>, ktoré na ňu dávaš. Potom ďalší štítok a jeho balíky.</li>
      <li>Pripoj skener cez USB a klikni <b>Načítať</b>. Pri prvom použití v okne vyber <b>Opticon USB Code Reader</b>.</li>
      <li>Skontroluj náhľad a klikni <b>Uložiť</b>. Potom Regál skener vymaže (iba ak v ňom nie sú Packeta zásielky).</li>
    </ol>
    <p class="si-status" data-si-status></p>
    <div class="actions"><button type="button" class="btn primary" data-si-read>Načítať zo skenera</button>
      <a class="btn" href="stitky.html" target="_blank" rel="noopener">Štítky políc na tlač</a></div>`;
  $('[data-si-read]').addEventListener('click', () => siRead());
  if (!d.open) d.showModal();
  if (autoStart) siRead();
}

function siStatus(text, kind = '') {
  const el = $('[data-si-status]');
  if (!el) return;
  el.textContent = text; el.dataset.kind = kind;
}

async function siRead() {
  if (SI.busy) return;
  SI.busy = true;
  const btn = $('[data-si-read]');
  if (btn) btn.disabled = true;
  try {
    const res = await readScanner({ onStatus: (t) => siStatus(t) });
    SI.scans = res.scans; SI.port = res.port;
    if (res.crcOk === false) toast('Kontrolný súčet zo skenera nesedí – skontroluj kódy v náhľade.', 'error');
    SI.plan = planImport(res.scans, { getParcel: (n) => store.getParcel(n), zones: store.getZones() });
    siRenderPlan();
  } catch (e) {
    siStatus(e.message || String(e), e.kind === 'cancel' ? '' : 'error');
  } finally {
    SI.busy = false;
    if (btn) btn.disabled = false;
  }
}

function siRenderPlan() {
  const p = SI.plan;
  const body = siBody();
  if (!p.total) {
    body.innerHTML = `<p class="si-empty">Skener je prázdny. Naskenuj štítok police a balíky a skús to znova.</p>
      <div class="actions"><button type="button" class="btn" data-si-again>Načítať znova</button></div>`;
    $('[data-si-again]', body).addEventListener('click', () => openScanImport());
    return;
  }
  const groups = new Map();
  p.items.forEach((it, i) => {
    const k = it.key;
    if (!groups.has(k)) groups.set(k, { title: placeText(it), list: [] });
    groups.get(k).list.push({ it, i });
  });
  const slots = planSlots(p.items);
  const statusText = (it, i) => (it.status === 'new' ? 'nová' : it.status === 'move' ? `presun z: ${it.from}` : 'už tam je')
    + (slots[i].slot ? ` · ${slots[i].keep ? '' : 'napíš '}č. ${slots[i].slot}` : '');
  const typeSel = () => '';   // zo skenera sa ukladá vždy ako krabica
  const placeOptions = [['', 'Neukladať'], ...SHELF_ORDER.map((s) => [`shelf:${s}`, `Polica ${s}`]), ['table:', 'Pracovný stôl'], ['front:', 'Pred stolom'], ['allegro:', 'Allegro polica']];
  const toSave = p.items.length;
  body.innerHTML = `
    <p class="si-summary"><b>${toSave}</b> ${toSave === 1 ? 'zásielka' : toSave < 5 ? 'zásielky' : 'zásielok'} na uloženie
      ${p.unplaced.length ? ` · <b>${p.unplaced.length}</b> bez miesta` : ''}
      ${p.ignored.length ? ` · <b>${p.ignored.length}</b> ${p.ignored.length === 1 ? 'kód' : 'kódov'} preskočených` : ''}</p>
    ${p.labelsSeen === 0 && p.unplaced.length ? '<p class="si-warn">V skeneri nie je žiadny štítok police (REGAL-…). Miesto zásielkam vyber nižšie, alebo nabudúce najprv naskenuj štítok police.</p>' : ''}
    ${[...groups.values()].map((g) => `
      <section class="si-group">
        <h3>${esc(g.title)} <span>${g.list.length}</span></h3>
        <ul class="si-list">${g.list.map(({ it, i }) => `
          <li class="${it.status}">
            <label class="si-check"><input type="checkbox" data-si-on="${i}" checked> <span class="mono">${esc(formatNumber(it.number))}</span></label>
            <span class="si-st">${esc(statusText(it, i))}${it.scans > 1 ? ` · naskenovaná ${it.scans}×${it.changedPlace ? ', platí posledné miesto' : ''}` : ''}</span>
            ${typeSel(it, i)}
          </li>`).join('')}</ul>
      </section>`).join('')}
    ${p.unplaced.length ? `
      <section class="si-group unplaced">
        <h3>Bez miesta <span>${p.unplaced.length}</span></h3>
        <p class="hint">Tieto zásielky boli naskenované pred prvým štítkom police.</p>
        <label class="field inline"><span>Kam ich dať?</span>
          <select data-si-unplaced>${placeOptions.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></label>
        <ul class="si-list">${p.unplaced.map((u) => `<li><span class="mono">${esc(formatNumber(u.number))}</span>${store.getParcel(u.number) ? `<span class="si-st">teraz: ${esc(locText(store.getParcel(u.number)))}</span>` : ''}</li>`).join('')}</ul>
      </section>` : ''}
    ${p.ignored.length ? `
      <section class="si-group ignored">
        <h3>Preskočené <span>${p.ignored.length}</span></h3>
        <ul class="si-list">${p.ignored.map((x) => `<li><span class="mono">${esc(x.code)}</span><span class="si-st">${esc(x.reason)}</span></li>`).join('')}</ul>
      </section>` : ''}
    <p class="si-status" data-si-status></p>
    <div class="actions split">
      <button type="button" class="btn" data-si-again>Načítať znova</button>
      <button type="button" class="btn primary" data-si-save>Uložiť</button>
    </div>`;
  const updateSaveLabel = () => {
    const on = $$('[data-si-on]', body).filter((c) => c.checked).length;
    const un = $('[data-si-unplaced]', body)?.value ? p.unplaced.length : 0;
    const n = on + un;
    const b = $('[data-si-save]', body);
    b.textContent = n ? `Uložiť ${n} ${n === 1 ? 'zásielku' : n < 5 ? 'zásielky' : 'zásielok'}` : 'Nič na uloženie';
    b.disabled = !n;
  };
  body.addEventListener('change', updateSaveLabel);
  updateSaveLabel();
  $('[data-si-again]', body).addEventListener('click', () => openScanImport(true));
  $('[data-si-save]', body).addEventListener('click', () => siSave());
}

const SHELF_ORDER = Object.entries(SHELF_GROUPS).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => `${g}${i + 1}`));

async function siSave() {
  const body = siBody();
  const p = SI.plan;
  const saveBtn = $('[data-si-save]', body);
  saveBtn.disabled = true;
  // vybrané zásielky + zásielky bez miesta, ak im používateľ miesto zvolil
  const chosen = p.items
    .map((it, i) => ({ ...it, on: $(`[data-si-on="${i}"]`, body)?.checked, package_type: 'box' }))
    .filter((it) => it.on);
  const unVal = $('[data-si-unplaced]', body)?.value || '';
  if (unVal) {
    const [location, sector] = unVal.split(':');
    for (const u of p.unplaced) {
      const ex = store.getParcel(u.number);
      chosen.push({ number: u.number, location, sector: sector || null, package_type: 'box', note: ex?.note || '' });
    }
  }
  const slots = planSlots(chosen);
  const toWrite = [];   // čísla, ktoré treba napísať na balíky
  const extra = { table: 0, front: 0 };   // balíky bez čísla v tejto dávke – každý na iný bod
  let saved = 0;
  try {
    for (const [i, it] of chosen.entries()) {
      const ex = store.getParcel(it.number);
      const { slot, keep } = slots[i];
      let x = null, y = null;
      if (isFloor(it.location)) {
        // zásielka už leží na tom istom mieste → bod nemeníme; inak podľa čísla
        [x, y] = keep && ex.location === it.location && ex.x != null ? [ex.x, ex.y] : floorPoint(it.location, slot, slot ? 0 : extra[it.location]++);
        if (slot && !keep) toWrite.push({ slot, number: it.number, location: it.location });
      }
      await store.saveParcel({
        tracking_number: it.number,
        location: it.location,
        sector: it.location === 'shelf' ? it.sector : null,
        x, y, slot,
        package_type: it.package_type || 'box',
        note: ex?.note || it.note || '',
      });
      saved++;
    }
  } catch (e) {
    siStatus(`Uloženie zlyhalo po ${saved} zásielkach: ${e.message}. Skener nemažem.`, 'error');
    saveBtn.disabled = false;
    return;
  }
  renderAll();
  toast(`Uložené zo skenera: ${saved}`);

  // mazať skener iba ak je v ňom presne to, čo Regál spracoval
  const allSaved = chosen.length === p.items.length + p.unplaced.length && chosen.length === saved;
  const reasons = [];
  if (p.packetaCount) reasons.push('sú v ňom Packeta zásielky – spracuj ich v Packete');
  else if (p.ignored.length) reasons.push('sú v ňom kódy, ktoré Regál nepozná');
  if (!allSaved) reasons.push('niektoré zásielky si neuložil');
  const writeHtml = toWrite.length ? `<div class="si-write"><b>Napíš fixkou na balíky:</b><ul>${toWrite.map((w) => `<li>${slotBadge(w.location, w.slot)}<span class="mono">${codeHtml(w.number)}</span><span class="si-st">${w.location === 'table' ? 'stôl · čiernou' : 'pred stolom · modrou'}</span></li>`).join('')}</ul></div>` : '';
  const finish = (html) => {
    const todo = !writeHtml && unnumbered().filter((p) => !isOldFloor(p)).length;
    body.innerHTML = `${html}${writeHtml}${todo ? `<p class="si-todo">Na stole a pred stolom je ${todo} ${todo === 1 ? 'balík' : todo < 5 ? 'balíky' : 'balíkov'} bez čísla.</p>` : ''}<div class="actions">${todo ? '<button type="button" class="btn" data-si-number>Očíslovať stôl</button>' : ''}<button type="button" class="btn primary" data-close-si>Hotovo</button></div>`;
    $('[data-close-si]', body).addEventListener('click', () => $('#scanimport-dialog').close());
    $('[data-si-number]', body)?.addEventListener('click', () => { $('#scanimport-dialog').close(); openNumbering(); });
  };
  if (reasons.length) {
    finish(`<p class="si-ok">Uložené: <b>${saved}</b> ✓</p><p class="si-warn">Skener som <b>nevymazal</b>: ${esc(reasons.join(' a '))}.</p>`);
    if (!p.packetaCount) {
      body.querySelector('.actions').insertAdjacentHTML('afterbegin', '<button type="button" class="btn" data-si-force>Vymazať skener aj tak</button>');
      $('[data-si-force]', body).addEventListener('click', async (e) => {
        if (!confirm('Naozaj vymazať všetky kódy v skeneri? Nedá sa to vrátiť.')) return;
        e.currentTarget.disabled = true;
        await siClear(finish, saved);
      });
    }
    return;
  }
  finish(`<p class="si-ok">Uložené: <b>${saved}</b> ✓</p><p class="si-status" data-si-status>Mažem skener…</p>`);
  await siClear(finish, saved);
}

async function siClear(finish, saved) {
  try {
    const r = await clearScannerIfUnchanged(SI.port, SI.scans, { onStatus: (t) => siStatus(t) });
    finish(r.cleared
      ? `<p class="si-ok">Uložené: <b>${saved}</b> ✓</p><p class="si-ok">Skener je vymazaný ✓ – môžeš ho odpojiť.</p>`
      : `<p class="si-ok">Uložené: <b>${saved}</b> ✓</p><p class="si-warn">Skener som nevymazal: ${esc(r.reason)}</p>`);
  } catch (e) {
    finish(`<p class="si-ok">Uložené: <b>${saved}</b> ✓</p><p class="si-warn">Skener sa nepodarilo vymazať: ${esc(e.message)} Zásielky sú v Regáli uložené.</p>`);
  }
}

// ======================================================================= inštalácia na plochu
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function updateInstallBar() {
  const dismissed = Number(localStorage.getItem('regal.installDismissed') || 0);
  const recentlyDismissed = Date.now() - dismissed < 7 * 24 * 3600 * 1000;
  $('#install-bar').hidden = isStandalone() || recentlyDismissed;
}

async function installApp() {
  if (deferredInstall) {
    // Android / Chrome / Edge: systémové okno inštalácie
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    if (choice?.outcome === 'accepted') $('#install-bar').hidden = true;
    return;
  }
  const ua = navigator.userAgent;
  const steps = isIos()
    ? (/CriOS|FxiOS|EdgiOS/.test(ua)
      ? ['Na iPhone sa dá pridať na plochu iba zo <b>Safari</b>. Skopíruj adresu stránky a otvor ju v Safari.', 'V Safari ťukni na <b>Zdieľať</b> (štvorček so šípkou hore).', 'Vyber <b>Pridať na plochu</b> a potvrď <b>Pridať</b>.']
      : ['Ťukni na tlačidlo <b>Zdieľať</b> (štvorček so šípkou hore) dolu alebo hore na lište Safari.', 'Zroluj nižšie a vyber <b>Pridať na plochu</b>.', 'Potvrď <b>Pridať</b>. Ikona Regál sa objaví na ploche.'])
    : /android/i.test(ua)
      ? ['Ťukni na <b>⋮</b> vpravo hore v prehliadači.', 'Vyber <b>Inštalovať aplikáciu</b> alebo <b>Pridať na plochu</b>.', 'Potvrď <b>Inštalovať</b>. Ikona Regál sa objaví na ploche.']
      : ['V Chrome alebo Edge klikni na ikonu <b>inštalácie</b> vpravo v adresnom riadku (monitor so šípkou),', 'alebo otvor menu <b>⋮</b> → <b>Uložiť a zdieľať</b> → <b>Inštalovať stránku ako aplikáciu</b>.', 'Potvrď <b>Inštalovať</b>.'];
  $('[data-install-steps]').innerHTML = steps.map((s) => `<li>${s}</li>`).join('');
  $('#ios-title').textContent = 'Pridať Regál na plochu';
  $('#ios-dialog').showModal();
}

// ======================================================================= hlášky
function toast(text, kind = '', action = null) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = 'toast';
  if (kind) t.dataset.kind = kind;
  t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const span = document.createElement('span');
  span.textContent = text;
  t.append(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = action.label;
    b.addEventListener('click', () => { t.remove(); action.fn(); });
    t.append(b);
  }
  box.append(t);
  const max = matchMedia('(max-width: 899px)').matches ? 1 : 3;   // na mobile iba posledná hláška – nezakrýva mapu
  while (box.children.length > max) box.firstChild.remove();
  setTimeout(() => t.remove(), action ? 7000 : 4500);
}

// ======================================================================= PWA a aktualizácie
let swReg = null, reloading = false, lastUpdateCheck = 0;

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('nosw')) {
    // núdzové vypnutie service workera: ?nosw
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
    caches?.keys().then((ks) => ks.forEach((k) => caches.delete(k)));
    return;
  }
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(w);
      });
    });
  }).catch((e) => console.warn('SW', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(false); });
}

async function checkForUpdate(manual) {
  if (!swReg) { if (manual) toast('Aktualizácie nie sú dostupné (service worker nebeží).'); return; }
  if (!manual && Date.now() - lastUpdateCheck < 10 * 60 * 1000) return;
  lastUpdateCheck = Date.now();
  try {
    await swReg.update();
    if (manual && !swReg.waiting && !swReg.installing) toast(`Máš najnovšiu verziu (${APP_VERSION}).`);
  } catch { if (manual) toast('Aktualizáciu sa nepodarilo overiť – skús neskôr.', 'error'); }
}

function showUpdateBanner(worker) {
  const b = $('#banner');
  b.hidden = false;
  b.innerHTML = '<span>Je pripravená nová verzia aplikácie.</span><button type="button" class="btn small">Obnoviť teraz</button>';
  $('button', b).addEventListener('click', () => worker.postMessage({ type: 'SKIP_WAITING' }));
}

start().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('afterbegin', `<p class="banner">Aplikáciu sa nepodarilo spustiť: ${esc(e.message)}</p>`);
});
