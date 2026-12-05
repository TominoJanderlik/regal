// Regál – rozšírenie: okienko vpravo dole na stránke Balíkova.
// Keď sa na stránke objaví „Číslo zásielky“ (po zadaní PIN), vyhľadá ju v Regáli a ukáže, kde leží.
(() => {
  if (window.__regalPanel) return;          // skript môže byť vložený viackrát
  window.__regalPanel = true;

  // ---------------------------------------------------------------- rozpoznanie čísla (zhodné s aplikáciou)
  const RULES = [
    /^SK\d[0-9A-Z]{15}$/, /^Z\d{10}$/, /^[A-Z]{2}\d{9}[A-Z]{2}$/, /^1Z[0-9A-Z]{16}$/,
    /^\d{14}$/, /^\d{11}$/, /^\d{10}$/, /^(JJD|JVGL)[0-9A-Z]{10,30}$/,
  ];
  const normalize = (s) => String(s || '').normalize('NFKC').replace(/[\u200B-\u200F\uFEFF]/g, '').toUpperCase().replace(/[\s\-_.\/\\:#]/g, '');
  const isParcel = (n) => n.length >= 8 && n.length <= 40 && /^[A-Z0-9]+$/.test(n) && RULES.some((r) => r.test(n));
  const looseParcel = (n) => n.length >= 8 && n.length <= 40 && /^[A-Z0-9]+$/.test(n) && (n.match(/\d/g) || []).length >= 5;
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').trim();
  const LABEL = /^č[ií]slo\s+z[aá]sielky\s*:?$/i;

  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();

  /** Všetky výskyty platného čísla zásielky na stránke (text aj hodnoty políčok), s prvkom a polohou. */
  function scanNumbers() {
    const out = [];
    const skip = (el) => !el || el.closest?.('#regal-panel-host, script, style, noscript, template');
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const raw = n.textContent;
      if (!raw || raw.length > 400 || !/\d/.test(raw)) continue;
      const el = n.parentElement;
      if (skip(el)) continue;
      const tokens = raw.split(/[\s,;|()]+/).map(normalize).filter(Boolean);
      const hit = tokens.find(isParcel) || (isParcel(normalize(raw)) ? normalize(raw) : null);
      if (hit) out.push({ number: hit, el });
    }
    for (const inp of document.querySelectorAll('input, textarea')) {
      if (skip(inp) || inp.type === 'password' || inp.type === 'hidden') continue;
      const v = normalize(inp.value);
      if (isParcel(v)) out.push({ number: v, el: inp });
    }
    return out;
  }

  function findLabels() {
    const labels = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let el = w.nextNode(); el && labels.length < 6; el = w.nextNode()) {
      if (el.closest('#regal-panel-host')) continue;
      if (LABEL.test(ownText(el)) || (el.childElementCount === 0 && LABEL.test(text(el)))) labels.push(el);
    }
    return labels;
  }

  function candidatesNear(label) {
    const out = [];
    const push = (s) => { if (s) out.push(s); };
    push(text(label.nextElementSibling));
    push(text(label.parentElement?.nextElementSibling));
    push(text(label.parentElement?.parentElement?.nextElementSibling));
    const row = label.closest('tr') || label.parentElement?.parentElement || label.parentElement;
    if (row) push(text(row).replace(text(label), ''));
    const input = row?.querySelector?.('input, textarea');
    if (input?.value) push(input.value);
    return out;
  }

  const cellText = (el) => {
    if (!el) return '';
    const vals = [...(el.querySelectorAll?.('input, textarea') || [])].map((i) => i.value).filter(Boolean);
    return [text(el), ...vals].join(' ');
  };
  const pick = (raw, loose) => {
    const tokens = String(raw || '').split(/[\s,;|]+/).map(normalize).filter(Boolean);
    return tokens.find(isParcel) || (loose && tokens.length === 1 && looseParcel(tokens[0]) ? tokens[0] : null);
  };
  const isLabelText = (s) => LABEL.test(String(s || '').replace(/\s+/g, ' ').trim());

  function findNumber() {
    // 0) tabuľka: bunka hneď za bunkou „Číslo zásielky“ (tak je to na stránke Balíkova)
    for (const row of document.querySelectorAll('tr, [role="row"]')) {
      const cells = [...row.querySelectorAll('th, td, [role="cell"], [role="gridcell"], [role="rowheader"]')];
      for (let i = 0; i < cells.length - 1; i++) {
        if (isLabelText(text(cells[i]))) { const n = pick(cellText(cells[i + 1]), true); if (n) return n; }
      }
    }
    const labels = findLabels();
    // 1) hodnota pri štítku „Číslo zásielky“ (v DOM vedľa neho)
    for (const label of labels) {
      for (const raw of candidatesNear(label)) {
        const tokens = raw.split(/[\s,;|]+/).map(normalize).filter(Boolean);
        const strict = tokens.find(isParcel);
        if (strict) return strict;
        if (tokens.length === 1 && looseParcel(tokens[0])) return tokens[0];
      }
    }
    // 1b) text stránky po riadkoch: riadok „Číslo zásielky …“ alebo riadok hneď za ním
    const lines = (document.body.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^č[ií]slo\s+z[aá]sielky\s*[:\-–]?\s*(.*)$/i);
      if (!m) continue;
      const same = pick(m[1], true);
      if (same) return same;
      for (const next of lines.slice(i + 1, i + 3)) {
        if (/^(meno|hodnota|vybra|centov|pozn[aá]mka|pr[ií]jemca|odosielate)/i.test(next)) break;
        const n = pick(next, true);
        if (n) return n;
      }
    }
    const all = scanNumbers();
    const unique = [...new Set(all.map((x) => x.number))];
    if (!unique.length) return null;
    // 2) číslo v tom istom riadku ako štítok (podľa polohy na obrazovke – nezávisí od štruktúry stránky)
    for (const label of labels) {
      const lr = label.getBoundingClientRect();
      if (!lr.height) continue;
      const cy = lr.top + lr.height / 2;
      const inRow = all.filter((x) => {
        const r = x.el.getBoundingClientRect();
        return r.height && Math.abs(r.top + r.height / 2 - cy) <= Math.max(14, lr.height) && r.left >= lr.left;
      });
      if (inRow.length) return inRow[0].number;
    }
    // 3) na stránke je práve jedno platné číslo zásielky
    return unique.length === 1 ? unique[0] : null;
  }


  // ---------------------------------------------------------------- pomocné funkcie pre prvky stránky Balíkova
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const isTextInput = (i) => i.tagName === 'TEXTAREA' || (i.tagName === 'INPUT' && !/^(hidden|checkbox|radio|submit|button|password|file|image|reset)$/i.test(i.type));
  const btnText = (b) => (text(b) || b.value || '').replace(/\s+/g, ' ');
  // stránky, kde okienko nehľadá miesto zásielky (príjem, sklad – je tam veľa čísel naraz)
  const noLookupPage = () => onSubmitPage() || /shipment-inventory/i.test(location.pathname);
  const onSubmitPage = () => /submit-shipment|accept-shipment/i.test(location.pathname) || document.documentElement.dataset.regalPodanie === '1' || document.documentElement.dataset.regalPrijemTest === '1';

  /** Tlačidlá stránky podľa textu (bez ľavého menu a bez nášho okienka). */
  function findButtons(re) {
    return [...document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')]
      .filter((b) => !b.closest('#regal-panel-host, nav, aside, [role="navigation"]') && re.test(btnText(b)) && visible(b));
  }
  /** Posledné textové políčko pred tlačidlom v tom istom bloku (napr. PIN pred „Zobraziť informácie…“). */
  function inputBefore(btn) {
    for (let a = btn.parentElement, k = 0; a && k < 6; a = a.parentElement, k++) {
      const ins = [...a.querySelectorAll('input, textarea')].filter((i) => isTextInput(i) && (btn.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_PRECEDING));
      if (ins.length) return ins[ins.length - 1];
    }
    return null;
  }
  /** Vpíše hodnotu tak, aby ju zaregistrovala aj aplikácia stránky (React / Angular / Vue). */
  function setValue(inp, v) {
    const proto = inp instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, v);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const SHOW_RE = /zobrazi[tť]\s+inform[aá]cie/i;
  const CONFIRM_RE = /potvrdenie\s+doru[cč]enia/i;
  function pinInput() {
    const b = findButtons(SHOW_RE)[0];
    const i = b && inputBefore(b);
    if (i) return i;
    return [...document.querySelectorAll('input')].find((x) => isTextInput(x) && visible(x)
      && /\bpin\b/i.test([x.name, x.id, x.placeholder, x.getAttribute('aria-label'), ...[...(x.labels || [])].map(text)].join(' '))
      && !/telef|e-?mail/i.test([x.name, x.id, x.placeholder, ...[...(x.labels || [])].map(text)].join(' '))) || null;
  }

  // ---------------------------------------------------------------- zaškrtnutie políčok pri výdaji
  // „Zákazník akceptuje zásielku.“ a „Potvrdiť dobierku“ zaškrtne samo; „Potvrdenie doručenia“ kliká používateľ.
  const BOX_RES = [/z[aá]kazn[ií]k\s+akceptuje\s+z[aá]sielku/i, /potvrdi[tť]\s+dobierku/i];
  function checkboxFor(re) {
    for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
      const lab = [...(cb.labels || [])].map(text).join(' ') || text(cb.closest('label')) || text(cb.parentElement) || cb.getAttribute('aria-label') || '';
      if (re.test(lab) && !cb.disabled && (visible(cb) || visible(cb.closest('label') || cb.parentElement))) return cb;
    }
    return null;
  }
  let boxesFor = null;   // zásielka, pri ktorej sme políčka už zaškrtli (ak ich odškrtneš, znova to neurobíme)
  function autoCheckBoxes() {
    if (!current || boxesFor === current) return;
    const boxes = BOX_RES.map(checkboxFor).filter(Boolean);
    if (!boxes.length) return;
    boxesFor = current;
    for (const cb of boxes) if (!cb.checked) cb.click();
  }

  // ---------------------------------------------------------------- hotovosť (dobierka)
  const AMOUNT_RE = /(\d{1,3}(?:[  .]\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:€|eur\b)/i;
  function parseAmount(s) {
    const m = String(s || '').match(AMOUNT_RE);
    if (!m) return null;
    let v = m[1].replace(/[  ]/g, '');
    v = v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v;
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }
  /** Suma „Vybrať hotovosť od zákazníka“ (inak „Hodnota dobierky“) zo stránky výdaja. */
  function findCash() {
    const lines = (document.body.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const grab = (re) => {
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re);
        if (!m) continue;
        const same = parseAmount(m[1]);
        if (same != null) return same;
        for (const nx of lines.slice(i + 1, i + 3)) {
          const v = parseAmount(nx);
          if (v != null) return v;
          if (/[a-zá-ž]{4,}/i.test(nx)) break;
        }
      }
      return null;
    };
    const c = grab(/^vybra[tť]\s+hotovos[tť](?:\s+od\s+z[aá]kazn[ií]ka)?\s*:?\s*(.*)$/i);
    return c != null ? c : grab(/^hodnota\s+dobierky\s*:?\s*(.*)$/i);
  }
  /** Bežné sumy, ktoré zákazník podá (najbližšie vyššie bankovky / okrúhle sumy). */
  function paidOptions(a) {
    const c = [5, 10, 20, 50, 100].map((s) => Math.ceil(a / s - 1e-9) * s).concat([10, 20, 50, 100, 200, 500]);
    return [...new Set(c.filter((v) => v >= a && v > 0))].sort((x, y) => x - y).slice(0, 4);
  }
  const money = (v) => `${(Number.isInteger(v) ? String(v) : v.toFixed(2)).replace('.', ',')} €`;
  const money2 = (v) => `${v.toFixed(2).replace('.', ',')} €`;
  let cash = null, paid = null, cashFor = null;
  function changeText() {
    if (paid == null) return '<span class="muted">Ťukni, koľko ti zákazník dal.</span>';
    const d = Math.round((paid - cash) * 100) / 100;
    return d >= 0 ? `Vydať: <b>${money2(d)}</b>` : `<span class="err">Chýba ešte: <b>${money2(-d)}</b></span>`;
  }
  function cashHtml() {
    if (!cash) return '';
    const opts = paidOptions(cash);
    return `<div class="cash" data-cash>
      <div class="cash-top"><span>Vybrať hotovosť</span><b>${money2(cash)}</b></div>
      <div class="cash-row"><span class="cash-l">Dal:</span>${opts.map((v) => `<span class="chip${paid === v ? ' on' : ''}" data-paid="${v}">${money(v)}</span>`).join('')}
        <input class="cash-in" data-paid-in inputmode="decimal" placeholder="iná" value="${paid != null && !opts.includes(paid) ? String(paid).replace('.', ',') : ''}"></div>
      <div class="cash-out" data-change>${changeText()}</div>
    </div>`;
  }
  function bindCash() {
    const box = body.querySelector('[data-cash]');
    if (!box) return;
    const out = box.querySelector('[data-change]');
    const inp = box.querySelector('[data-paid-in]');
    box.querySelectorAll('[data-paid]').forEach((el) => el.addEventListener('click', () => {
      paid = Number(el.dataset.paid);
      box.querySelectorAll('[data-paid]').forEach((x) => x.classList.toggle('on', x === el));
      inp.value = ''; out.innerHTML = changeText();
    }));
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value.replace(/\s/g, '').replace(',', '.'));
      paid = Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
      box.querySelectorAll('[data-paid]').forEach((x) => x.classList.remove('on'));
      out.innerHTML = changeText();
    });
    inp.addEventListener('keydown', (e) => e.stopPropagation(), true);
  }
  function updateCash() {
    autoCheckBoxes();
    const c = current ? findCash() : null;
    const v = c && c > 0 ? c : null;
    if (cashFor !== current) { cashFor = current; paid = null; }
    if (v === cash) return;
    cash = v;
    if (host.isConnected && current) render();
  }

  // ---------------------------------------------------------------- pamäť PIN-ov (iba v tomto počítači, 7 dní)
  const PIN_DAYS = 7, PIN_MAX_AGE = 21 * 864e5;   // bežne sa mažú pri pondelkovej kontrole (staršie ako 7 dní), najneskôr po 3 týždňoch
  let pinList = [];
  let pinCtx = null;          // posledný zadaný PIN – čaká, kým sa ukáže číslo zásielky
  let view = null;            // 'history' = zoznam PIN-ov v okienku
  let pendShown = null;       // nedokončený výdaj, pre ktorý sme už okienko rozbalili
  const freshPins = (l) => (Array.isArray(l) ? l : []).filter((x) => x && x.pin && Date.now() - x.at < PIN_MAX_AGE);
  async function loadPins() { try { pinList = freshPins((await chrome.storage.local.get('pins')).pins); } catch { /* rozšírenie aktualizované */ } return pinList; }
  async function savePins(l) { pinList = freshPins(l).slice(0, 300); try { await chrome.storage.local.set({ pins: pinList }); } catch { /* nevadí */ } }
  async function rememberPin(raw) {
    const pin = String(raw || '').trim();
    if (!/^[A-Za-z0-9]{3,20}$/.test(pin)) return;
    pinCtx = { pin, at: Date.now(), number: null };
    const l = await loadPins();
    const old = l.find((x) => x.pin === pin);
    const rec = { pin, at: Date.now(), number: old?.number || null, status: old?.status === 'delivered' ? 'delivered' : 'shown' };
    await savePins([rec, ...l.filter((x) => x !== old)]);
  }
  async function attachNumber(number) {
    if (!pinCtx || pinCtx.number === number || Date.now() - pinCtx.at > 120000) return;
    pinCtx.number = number;
    const l = await loadPins();
    const r = l.find((x) => x.pin === pinCtx.pin);
    if (r && r.number !== number) { r.number = number; await savePins(l); }
  }
  async function markPin(number, status) {
    const l = await loadPins();
    let changed = false;
    for (const x of l) if (x.number === number && x.status !== status) { x.status = status; changed = true; }
    if (changed) await savePins(l);
  }
  const pendingPin = () => pinList.find((x) => x.status === 'shown' && x.number && Date.now() - x.at < 12 * 3600e3) || null;
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'práve teraz' : m < 60 ? `pred ${m} min` : m < 1440 ? `pred ${Math.floor(m / 60)} h` : new Date(t).toLocaleDateString('sk-SK'); };
  const when = (t) => new Date(t).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const ST = { shown: 'nedokončený', delivered: 'vydaná ✓', dismissed: 'nevydaná' };
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch.pins) return;
      pinList = freshPins(ch.pins.newValue);
      if (!current && host.isConnected) render();
    });
  } catch { /* nevadí */ }

  // ---------------------------------------------------------------- ručne „Vydaná“ (keď Regál výdaj nespracoval sám)
  let notice = null;   // { kind: 'ok' | 'err', text, number, backup, at }
  async function markDeliveredManually(number) {
    const lk = await send({ type: 'lookup', number });
    const backup = lk?.ok ? lk.parcel : null;
    const r = await send({ type: 'release', number });
    if (!r?.ok) { notice = { kind: 'err', text: r?.error || 'Z Regálu sa ju nepodarilo odstrániť.', at: Date.now() }; render(); return; }
    await markPin(number, 'delivered');
    logDelivery(number, null, true);
    const removed = r.result?.status === 'released';
    notice = { kind: 'ok', number, backup: removed ? backup : null, at: Date.now(),
      text: removed ? `${fmt(number)} – vydaná ✓, odstránená z Regálu.` : `${fmt(number)} – vydaná ✓ (v Regáli už nebola).` };
    render();
    setTimeout(() => { if (!current) render(); }, 20500);
  }
  async function undoManual() {
    const n = notice;
    if (!n?.backup) return;
    const r = await send({ type: 'restore', parcel: n.backup });
    if (!r?.ok) { notice = { kind: 'err', text: r?.error || 'Zásielku sa nepodarilo vrátiť.', at: Date.now() }; render(); return; }
    await markPin(n.number, 'shown');
    notice = { kind: 'ok', text: `${fmt(n.number)} – vrátená do Regálu.`, at: Date.now() };
    render();
  }
  const noticeHtml = () => (notice && Date.now() - notice.at < 20000
    ? `<div class="msg ${notice.kind}">${esc(notice.text)}${notice.backup ? ' <span class="link" data-undo-manual>Späť</span>' : ''}</div>` : '');
  const bindNotice = () => root.querySelector('[data-undo-manual]')?.addEventListener('click', undoManual);

  /** „Pokračovať“ / „Použiť“: vpíše PIN a zobrazí zásielku (inde na Balíkove najprv otvorí výdaj). */
  function resumePin(pin) {
    view = null;
    const inp = pinInput(), btn = findButtons(SHOW_RE)[0];
    if (inp && btn) { inp.focus(); setValue(inp, pin); hiddenFor = null; btn.click(); return; }
    if (!isTop) return;
    sessionStorage.setItem('regal-resume-pin', JSON.stringify({ pin, at: Date.now() }));
    location.href = `${location.origin}/shipment-delivery`;
  }
  // ---------------------------------------------------------------- pondelková kontrola PIN-ov (so skladom SPS)
  // Každý pondelok ráno: zásielky, pri ktorých si zadal PIN a ktoré sú ešte v „Aktuálny stav skladu“,
  // ukáže na kontrolu (nezabudol si odkliknúť vydanie?). Po kontrole zmaže PIN-y staršie ako 7 dní.
  let pinCheck = { lastDone: 0 };
  let checkRun = null;           // { since, manual, result }
  // ručná kontrola prežije aj načítanie stránky skladu (otvorené cez menu)
  try { const m = Number(sessionStorage.getItem('regal-check-manual') || 0); if (m && Date.now() - m < 120000) checkRun = { manual: true }; } catch { /* nevadí */ }
  const recentJson = [];         // posledné JSON odpovede stránky (od sondy)
  const sondaIds = new Set();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__regalSonda) return;
    if (e.data.id != null) { if (sondaIds.has(e.data.id)) return; sondaIds.add(e.data.id); }
    recentJson.push({ at: Date.now(), data: e.data.data });
    if (recentJson.length > 15) recentJson.shift();
  });
  // údaje, ktoré stránka načítala skôr, než sa rozšírenie spustilo
  if (window.top === window) { try { window.postMessage({ __regalSondaReplay: true }, location.origin); } catch { /* nevadí */ } }
  function lastMondayMorning() {
    const d = new Date();
    d.setHours(5, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (d.getTime() > Date.now()) d.setDate(d.getDate() - 7);
    return d.getTime();
  }
  const checkCandidates = () => pinList.filter((x) => x.number && x.status !== 'dismissed');
  const checkDue = () => pinCheck.lastDone < lastMondayMorning() && checkCandidates().length > 0;
  async function loadCheck() { try { pinCheck = (await chrome.storage.local.get('pinCheck')).pinCheck || { lastDone: 0 }; } catch { /* nevadí */ } }
  async function finishCheck(keepNumbers = []) {
    pinCheck = { lastDone: Date.now() };
    try { await chrome.storage.local.set({ pinCheck }); } catch { /* nevadí */ }
    const keep = new Set(keepNumbers);
    const l = await loadPins();
    await savePins(l.filter((x) => Date.now() - x.at < PIN_DAYS * 864e5 || keep.has(x.number)));
  }
  const STOCK_TITLE = /^aktu[aá]lny\s+stav\s+skladu$/i;
  function isStockPage() {
    if (/stock|inventory|warehouse|sklad/i.test(location.pathname)) return true;
    for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, span, div, p')) {
      if (el.childElementCount || !STOCK_TITLE.test(text(el))) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.left > 240 && !el.closest('nav, aside, #regal-panel-host')) return true;   // nadpis stránky, nie položka v menu
    }
    return false;
  }
  function openStockPage() {
    const el = [...document.querySelectorAll('a, button, li, span, div, [role="button"]')]
      .find((x) => !x.closest('#regal-panel-host') && STOCK_TITLE.test(text(x)) && visible(x) && x.getBoundingClientRect().left < 240);
    if (!el) return false;
    (el.closest('a, button, [role="button"], li') || el).click();
    return true;
  }
  function walkVals(v, fn, d = 0) {
    if (d > 9 || v == null) return;
    if (typeof v === 'string') { fn(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => walkVals(x, fn, d + 1)); return; }
    if (typeof v === 'object') for (const x of Object.values(v)) walkVals(x, fn, d + 1);
  }
  /** Zásielky na výdaj, ktoré sú v sklade SPS (tabuľka aj údaje stránky) – bez „Podaných“ (odosielané zákazníkmi). */
  const SENT = /\bpodan[ýáy]/i;
  function walkObjs(v, fn, d = 0) {
    if (d > 9 || v == null || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x) => walkObjs(x, fn, d + 1)); return; }
    fn(v);
    for (const x of Object.values(v)) walkObjs(x, fn, d + 1);
  }
  function stockNumbers(since) {
    const set = new Set();
    for (const { number, el } of scanNumbers()) {
      const row = el.closest('tr, [role="row"]') || el.parentElement?.parentElement;
      if (row && SENT.test(text(row))) continue;
      set.add(number);
    }
    for (const r of recentJson) {
      if (r.at < since) continue;
      walkObjs(r.data, (o) => {
        const vals = Object.values(o).filter((x) => typeof x === 'string');
        const nums = vals.map(normalize).filter(isParcel);
        if (!nums.length) return;
        const status = [JSON.stringify(o.status ?? o.state ?? o.stav ?? ''), ...vals].join(' ');
        if (SENT.test(status)) return;
        for (const n of nums) set.add(n);
      });
    }
    return set;
  }
  // ---------------------------------------------------------------- lehota uloženia (Aktuálny stav skladu)
  // Pri zásielke je číslo dní do konca lehoty, záporné = po lehote. Pošleme ho do Regálu (ukáže „Na vrátenie“).
  const EXP_KEY = /expir|lehot|dn[íi]\b|days?|zost[aá]v|remain|deadline|storage|ulo[žz]/i;
  const DAYS_TXT = /^([+\-−–]?)\s*(\d{1,3})\s*(?:d|dn[íi]|dni|deň|dňa|days?)?\.?$/i;
  const parseDays = (s) => { const m = String(s).trim().match(DAYS_TXT); return m ? (m[1] && m[1] !== '+' ? -1 : 1) * Number(m[2]) : null; };
  const todayUtc = () => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  function dateDays(v) {
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    let t = m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : null;
    if (t == null && (m = s.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/))) t = Date.UTC(+m[3], m[2] - 1, +m[1]);
    return t == null ? null : Math.round((t - todayUtc()) / 864e5);
  }
  const expDiag = { headers: [], keys: [] };
  function stockExpiry() {
    const out = new Map();
    // 1) tabuľka na stránke: stĺpec podľa nadpisu (alebo triedy bunky), inak bunka so záporným číslom
    for (const { number, el } of scanNumbers()) {
      const row = el.closest('tr, [role="row"], mat-row, .mat-row, .mat-mdc-row');
      if (!row || SENT.test(text(row))) continue;
      const cells = [...row.children];
      const table = row.closest('table, [role="grid"], [role="table"], mat-table, .mat-table, .mat-mdc-table');
      const heads = table ? [...table.querySelectorAll('th, [role="columnheader"], mat-header-cell, .mat-header-cell, .mat-mdc-header-cell')].map(text) : [];
      if (heads.length && !expDiag.headers.length) expDiag.headers = heads.slice(0, 20);
      let d = null;
      const hi = heads.findIndex((h) => EXP_KEY.test(h) && !/podan|pridan|prijat/i.test(h));
      if (hi >= 0 && cells[hi]) d = parseDays(text(cells[hi])) ?? dateDays(text(cells[hi]));
      if (d == null) for (const c of cells) if (EXP_KEY.test(c.className || '')) { d = parseDays(text(c)); if (d != null) break; }
      if (d == null) for (const c of cells) { const s = text(c); if (/^[\-−–]\d{1,3}$/.test(s)) { d = parseDays(s); break; } }
      if (d != null) out.set(number, d);
    }
    // 2) údaje stránky (JSON), keď tabuľka lehotu neukazuje
    for (const r of recentJson) {
      walkObjs(r.data, (o) => {
        const vals = Object.values(o).filter((x) => typeof x === 'string');
        const nums = vals.map(normalize).filter(isParcel);
        if (!nums.length) return;
        if (!expDiag.keys.length) expDiag.keys = Object.keys(o).slice(0, 40);
        let d = null;
        for (const [k, v] of Object.entries(o)) {
          if (!EXP_KEY.test(k) || /created|insert|accept|prijat|podan/i.test(k)) continue;
          if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 400 && /day|dn|remain|zost/i.test(k)) { d = v; break; }
          if (typeof v === 'string') { d = dateDays(v) ?? (/day|dn|remain|zost/i.test(k) ? parseDays(v) : null); if (d != null) break; }
        }
        if (d != null) for (const n of nums) if (!out.has(n)) out.set(n, d);
      });
    }
    return out;
  }
  let expSent = { sig: '', at: 0 };
  async function maybeSendExpiry() {
    if (!isTop || !isStockPage()) return;
    const m = stockExpiry();
    const items = [...m].map(([n, d]) => ({ n, d }));
    const sig = JSON.stringify(items);
    if (sig === expSent.sig && Date.now() - expSent.at < 10 * 60e3) return;
    if (!items.length && Date.now() - expSent.at < 60e3) return;
    expSent = { sig, at: Date.now() };
    const info = { at: Date.now(), found: items.length, expired: items.filter((x) => x.d < 0).length, headers: expDiag.headers, keys: expDiag.keys };
    if (items.length) {
      const r = await send({ type: 'setExpiry', items });
      info.updated = r?.ok ? r.updated : null;
      info.error = r?.ok ? null : r?.error || null;
    }
    try { await chrome.storage.local.set({ expiryInfo: info }); } catch { /* nevadí */ }
  }
  setInterval(() => { if (document.visibilityState === 'visible') maybeSendExpiry(); }, 4000);

  function maybeRunCheck() {
    if (!isTop || current || !(checkDue() || checkRun?.manual)) return;
    if (!isStockPage()) return;
    if (!checkRun || !checkRun.since) checkRun = { ...(checkRun || {}), since: Date.now() - 10000, at: Date.now() };
    if (checkRun.result || Date.now() - checkRun.at < 2500) return;
    const stock = stockNumbers(checkRun.since);
    if (!stock.size && Date.now() - checkRun.at < 12000) return;   // údaje sa ešte načítavajú
    const flagged = checkCandidates().filter((x) => stock.has(x.number));
    checkRun.result = { stock: stock.size, checked: checkCandidates().length, flagged: flagged.map((x) => x.number) };
    sessionStorage.removeItem('regal-check-manual');
    view = 'check';
    card.classList.remove('mini'); show(); render();
  }

  function tryResume() {
    let r = null;
    try { r = JSON.parse(sessionStorage.getItem('regal-resume-pin') || 'null'); } catch { /* nevadí */ }
    if (!r || Date.now() - r.at > 60000) { sessionStorage.removeItem('regal-resume-pin'); return true; }
    const inp = pinInput(), btn = findButtons(SHOW_RE)[0];
    if (!inp || !btn) return false;
    sessionStorage.removeItem('regal-resume-pin');
    inp.focus(); setValue(inp, r.pin); btn.click();
    return true;
  }

  // ---------------------------------------------------------------- okienko (Shadow DOM – štýly stránky ho neovplyvnia)
  const host = document.createElement('div');
  host.id = 'regal-panel-host';
  host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; }
    .card { width: 320px; background: #fff; color: #16203A; border-radius: 14px; box-shadow: 0 12px 34px -10px rgba(10,16,32,.45), 0 0 0 1px rgba(22,32,58,.12); overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 8px 10px 8px 12px; background: #16203A; color: #fff; cursor: pointer; user-select: none; }
    .head b { font-size: 13px; letter-spacing: .02em; }
    .head .num { flex: 1; font-size: 13px; opacity: .85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .head button { all: unset; cursor: pointer; width: 24px; height: 24px; text-align: center; line-height: 24px; border-radius: 6px; font-size: 16px; }
    .head button:hover { background: rgba(255,255,255,.15); }
    .logo { width: 18px; height: 18px; }
    .body > * { min-width: 0; }
    .body { padding: 12px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; max-height: calc(100vh - 90px); overflow: auto; }
    .place { display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-radius: 10px; background: #FFC21A; color: #16203A;
      border: 5px solid transparent; background: linear-gradient(#FFC21A,#FFC21A) padding-box, repeating-linear-gradient(-45deg,#16203A 0 9px,#FFC21A 9px 18px) border-box; }
    .place.allegro { background: linear-gradient(#E6D7FF,#E6D7FF) padding-box, repeating-linear-gradient(-45deg,#7B3FCF 0 9px,#E6D7FF 9px 18px) border-box; }
    .big { font-size: 38px; font-weight: 800; line-height: .95; letter-spacing: -.01em; }
    .where { font-size: 14px; font-weight: 600; line-height: 1.2; }
    .meta { font-size: 13px; color: #4B5670; }
    .note { font-size: 13px; background: #EEF1F4; padding: 6px 8px; border-radius: 8px; }
    svg.map { width: 100%; height: auto; display: block; background: #F4F6F1; border-radius: 8px; }
    .msg { font-size: 14px; line-height: 1.4; }
    .msg.err { color: #C62F2F; } .msg.warn { color: #9A5B00; } .msg.ok { color: #17845F; font-weight: 600; }
    .muted { color: #7B849A; } .err { color: #C62F2F; }
    .row { display: flex; gap: 8px; }
    .btn { all: unset; box-sizing: border-box; min-width: 0; cursor: pointer; flex: 1; text-align: center; padding: 9px 10px; border-radius: 9px; font-size: 14px; font-weight: 600; border: 1.5px solid #C3CBD6; color: #16203A; }
    .btn:hover { border-color: #7B849A; }
    .btn.danger { background: #C62F2F; border-color: #C62F2F; color: #fff; }
    .btn.primary { background: #1F4FD8; border-color: #1F4FD8; color: #fff; }
    .btn.sm { flex: 0 0 auto; padding: 5px 9px; font-size: 13px; }
    .btn.pulse { animation: pulse 1s ease-in-out 3; }
    @keyframes pulse { 50% { box-shadow: 0 0 0 5px rgba(198,47,47,.3); } }
    .btn[disabled] { opacity: .5; pointer-events: none; }
    .link { all: unset; cursor: pointer; font-size: 13px; color: #1F4FD8; font-weight: 600; }
    .mini .body { display: none; }
    .mini { width: auto; max-width: 320px; }
    .cash { border-radius: 10px; background: #E9F7EF; border: 2px solid #17845F; padding: 8px 10px; display: grid; gap: 7px; }
    .cash-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 14px; font-weight: 600; }
    .cash-top b { font-size: 26px; font-weight: 800; }
    .cash-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .cash-l { font-size: 13px; color: #4B5670; }
    .chip { cursor: pointer; padding: 3px 6px; border-radius: 8px; border: 1.5px solid #9CC7B0; background: #fff; font-size: 14px; font-weight: 700; }
    .chip.on { background: #17845F; border-color: #17845F; color: #fff; }
    .cash-in { width: 50px; height: 30px; border: 1.5px solid #9CC7B0; border-radius: 8px; padding: 0 6px; font-size: 14px; }
    .cash-out { font-size: 15px; } .cash-out b { font-size: 22px; font-weight: 800; }
    .pend { border-radius: 10px; background: #FFF3CC; border: 2px solid #FFC21A; padding: 8px 10px; display: grid; gap: 6px; }
    .pend-h { font-size: 13px; font-weight: 700; }
    .pend-n { font-size: 15px; font-weight: 700; letter-spacing: .02em; }
    .pin { font: 800 18px ui-monospace, Consolas, monospace; letter-spacing: .08em; }
    .hist { display: grid; gap: 4px; max-height: 330px; overflow: auto; }
    .h-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; background: #EEF1F4; }
    .h-info { flex: 1; min-width: 0; }
    .h-n { font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .h-m { font-size: 12px; color: #4B5670; }
    .h-btns { display: grid; gap: 4px; }
    .pend .row { gap: 6px; } .pend .row .btn { padding-left: 4px; padding-right: 4px; font-size: 14px; }
    .btn.deliv { border-color: #17845F; color: #17845F; }
  </style>
  <div class="card" part="card">
    <div class="head" data-toggle title="Zbaliť / rozbaliť">
      <svg class="logo" viewBox="0 0 32 32"><rect x="3" y="4" width="26" height="24" rx="3" fill="none" stroke="#fff" stroke-width="2.6"/><path d="M3 13h26M3 21h26M16 4v24" stroke="#fff" stroke-width="2.6"/><rect x="18.5" y="14.8" width="8" height="4.6" rx="1" fill="#FFC21A"/></svg>
      <b>Regál</b><span class="num" data-num></span>
      <button data-close title="Skryť">✕</button>
    </div>
    <div class="body" data-body></div>
  </div>`;
  const card = root.querySelector('.card');
  const body = root.querySelector('[data-body]');
  const numEl = root.querySelector('[data-num]');
  let current = null;        // číslo, ktoré je práve zobrazené
  let state = null;          // výsledok vyhľadania
  let hiddenFor = null;      // používateľ okienko zavrel pre toto číslo
  let releasedTimer = null;

  root.querySelector('[data-toggle]').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) return;
    card.classList.toggle('mini');
    sessionStorage.setItem('regal-mini', card.classList.contains('mini') ? '1' : '0');
  });
  root.querySelector('[data-close]').addEventListener('click', () => {
    if (!current) sessionStorage.setItem('regal-idle-hidden', String(Date.now()));
    hiddenFor = current; host.remove();
  });
  const isTop = window.top === window;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (/^SK\d[0-9A-Z]{15}$/.test(n) ? `${n.slice(0, 6)} ${n.slice(6, 12)} ${n.slice(12)}` : n.replace(/(.{4})(?=.)/g, '$1 '));
  const send = (msg) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false, error: chrome.runtime.lastError?.message || 'Rozšírenie neodpovedá.' })); }
    catch (e) { resolve({ ok: false, error: 'Rozšírenie bolo aktualizované – obnov stránku (F5).' }); }
  });

  function show() { if (!host.isConnected) document.documentElement.append(host); }
  // ---------------------------------------------------------------- mini mapa
  const GROUPS = { A: 4, B: 4, C: 3, D: 4, E: 2, F: 2 };
  const lerp = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  const qp = (q, u, v) => lerp(lerp(q[0], q[1], u), lerp(q[3], q[2], u), v);
  const centroid = (p) => [p.reduce((s, x) => s + x[0], 0) / p.length, p.reduce((s, x) => s + x[1], 0) / p.length];
  function sectors(z) {
    const out = [];
    for (const [name, n] of Object.entries(GROUPS)) {
      const g = z.groups?.[name]; if (!g?.quad) continue;
      for (let i = 0; i < n; i++) {
        const a = i / n, b = (i + 1) / n;
        let poly = g.dir === 'v' ? [qp(g.quad, 0, a), qp(g.quad, 1, a), qp(g.quad, 1, b), qp(g.quad, 0, b)]
          : [qp(g.quad, a, 0), qp(g.quad, b, 0), qp(g.quad, b, 1), qp(g.quad, a, 1)];
        if (g.tile) { const [cx, cy] = centroid(poly), [w, h] = g.tile; poly = [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]]; }
        else if (g.box) { const xs = poly.map((p) => p[0]); const y0 = (poly[0][1] + poly[1][1]) / 2, y1 = (poly[2][1] + poly[3][1]) / 2; poly = [[Math.min(...xs), y0], [Math.max(...xs), y0], [Math.max(...xs), y1], [Math.min(...xs), y1]]; }
        out.push({ sector: `${name}${g.reverse ? n - i : i + 1}`, poly });
      }
    }
    return out;
  }
  function miniMap(z, p) {
    if (!z?.groups) return '';
    const W = 320, H = 200, pts = (q) => q.map(([x, y]) => `${(x * W).toFixed(1)},${(y * H).toFixed(1)}`).join(' ');
    let s = '';
    const area = (k, fill, stroke, dash) => { const g = z.groups[k]; if (g?.quad) s += `<polygon points="${pts(g.quad)}" fill="${fill}" stroke="${stroke}" stroke-width="${p.location === k ? 3 : 1.5}" ${dash ? 'stroke-dasharray="4 3"' : ''}/>`; };
    area('table', p.location === 'table' ? '#FFE08A' : '#D8C1A0', p.location === 'table' ? '#16203A' : '#9C7A55');
    area('front', p.location === 'front' ? '#FFE08A' : '#E3E8E1', p.location === 'front' ? '#16203A' : '#8FA39A', true);
    area('allegro', p.location === 'allegro' ? '#FFC21A' : '#E6D7FF', '#7B3FCF');
    for (const sec of sectors(z)) {
      const on = p.location === 'shelf' && p.sector === sec.sector;
      const [cx, cy] = centroid(sec.poly);
      s += `<polygon points="${pts(sec.poly)}" fill="${on ? '#FFC21A' : '#D8C1A0'}" stroke="${on ? '#16203A' : '#9C7A55'}" stroke-width="${on ? 2.5 : 1}"/>`;
      s += `<text x="${cx * W}" y="${cy * H + 3.5}" font-size="10" font-weight="700" text-anchor="middle" fill="#4A3826">${sec.sector}</text>`;
    }
    if ((p.location === 'table' || p.location === 'front') && p.x != null) {
      const ink = p.slot ? (p.location === 'front' ? '#1F4FD8' : '#111') : '#FFC21A';
      s += `<circle cx="${p.x * W}" cy="${p.y * H}" r="${p.slot ? 10 : 7}" fill="${ink}" stroke="${p.slot ? '#FFC21A' : '#16203A'}" stroke-width="2.5"/>`;
      if (p.slot) s += `<text x="${p.x * W}" y="${p.y * H + 4}" font-size="11" font-weight="800" text-anchor="middle" fill="#fff">${p.slot}</text>`;
    }
    return `<svg class="map" viewBox="0 0 ${W} ${H}" aria-label="Mapa uloženia">${s}</svg>`;
  }


  // ---------------------------------------------------------------- vykreslenie
  const LOC = { shelf: 'Polica, sektor', table: 'Pracovný stôl', front: 'Na zemi pred stolom', allegro: 'Fialová Allegro polica' };

  function historyHtml() {
    const rows = pinList.map((x, i) => `<div class="h-row">
        <div class="h-info"><div class="h-n">${x.number ? esc(fmt(x.number)) : '<i>číslo sa nezobrazilo</i>'}</div>
        <div class="h-m">${esc(when(x.at))} · ${ST[x.status] || ''}</div></div>
        <span class="pin">${esc(x.pin)}</span>
        <span class="h-btns"><span class="btn sm" data-use="${i}" title="Vpísať PIN a zobraziť zásielku">Použiť</span>
        ${x.status === 'shown' && x.number ? `<span class="btn sm deliv" data-deliv="${i}" title="Zásielku si zákazníkovi vydal – označí ju ako vydanú a odstráni z Regálu">Vydaná</span>` : ''}</span></div>`).join('');
    return `${noticeHtml()}<div class="msg"><b>Posledné PIN-y</b> <span class="muted">· iba v tomto počítači</span></div>
      <div class="hist">${rows || '<div class="msg muted">Zatiaľ žiadne.</div>'}</div>
      <div class="row"><span class="btn" data-back>Späť</span><span class="btn" data-check-now title="Porovnať so skladom SPS teraz">Skontrolovať so skladom</span></div>`;
  }

  function render() {
    numEl.textContent = current ? fmt(current) : view === 'history' ? 'posledné PIN-y' : view === 'check' ? 'kontrola PIN-ov' : 'čakám na číslo zásielky';
    if (!current) {
      if (view === 'check' && checkRun?.result) {
        const res = checkRun.result;
        const flagged = res.flagged.map((n) => pinList.find((x) => x.number === n)).filter((x) => x && x.status !== 'dismissed');
        body.innerHTML = `<div class="msg"><b>Pondelková kontrola PIN-ov</b></div>
          ${res.stock ? `<div class="msg muted">V sklade SPS som našiel ${res.stock} ${res.stock === 1 ? 'zásielku' : res.stock < 5 ? 'zásielky' : 'zásielok'} na výdaj (bez podaných). Porovnal som ${res.checked} ${res.checked === 1 ? 'zásielku' : res.checked < 5 ? 'zásielky' : 'zásielok'}, pri ktorých si zadával PIN.</div>`
            : '<div class="msg warn">V sklade som nenašiel žiadne zásielky – je stránka načítaná? Skús ju obnoviť (F5).</div>'}
          ${flagged.length ? `<div class="msg warn">Tieto sú stále v sklade SPS – vydal si ich?</div>
            <div class="hist">${flagged.map((x) => `<div class="pend">
              <div class="pend-n">${esc(fmt(x.number))}</div>
              <div class="h-m">${esc(when(x.at))} · PIN <span class="pin">${esc(x.pin)}</span>${x.status === 'delivered' ? ' · potvrdenie sa asi nepodarilo' : ''}</div>
              <div class="row"><span class="btn primary" data-fix="${esc(x.pin)}">Dokončiť výdaj</span><span class="btn" data-keep="${esc(x.number)}">Nevydaná, ostáva</span></div></div>`).join('')}</div>`
            : res.stock ? '<div class="msg ok">Všetko sedí ✓ – nič nečaká na odkliknutie.</div>' : ''}
          <div class="row"><span class="btn${flagged.length ? '' : ' primary'}" data-check-done>Hotovo – zmazať staré PIN-y</span></div>`;
        root.querySelectorAll('[data-fix]').forEach((b) => b.addEventListener('click', () => { view = null; checkRun = null; resumePin(b.dataset.fix); }));
        root.querySelectorAll('[data-keep]').forEach((b) => b.addEventListener('click', async () => { await markPin(b.dataset.keep, 'dismissed'); render(); }));
        root.querySelector('[data-check-done]').addEventListener('click', async () => {
          await finishCheck(flagged.map((x) => x.number));
          view = null; checkRun = null; card.classList.add('mini'); render();
        });
        return;
      }
      if (view === 'history') {
        body.innerHTML = historyHtml();
        root.querySelector('[data-back]').addEventListener('click', () => { view = null; render(); });
        root.querySelector('[data-check-now]').addEventListener('click', () => {
          checkRun = { manual: true }; view = null;
          sessionStorage.setItem('regal-check-manual', String(Date.now()));
          if (!isStockPage() && !openStockPage()) { body.insertAdjacentHTML('afterbegin', '<div class="msg warn">Otvor v menu Balíkova „Aktuálny stav skladu“.</div>'); return; }
          render();
        });
        root.querySelectorAll('[data-use]').forEach((b) => b.addEventListener('click', () => resumePin(pinList[Number(b.dataset.use)].pin)));
        root.querySelectorAll('[data-deliv]').forEach((b) => b.addEventListener('click', () => {
          b.textContent = '…'; b.style.pointerEvents = 'none';
          markDeliveredManually(pinList[Number(b.dataset.deliv)].number);
        }));
        bindNotice();
        return;
      }
      const pend = pendingPin();
      const due = (checkDue() && !sessionStorage.getItem('regal-check-later')) || checkRun?.manual;
      const dueHtml = due ? `<div class="pend">
          <div class="pend-h">${checkRun?.manual ? 'Kontrola PIN-ov so skladom' : 'Pondelková kontrola PIN-ov'}</div>
          <div class="msg">${isStockPage() ? 'Porovnávam so skladom…' : 'Otvor Aktuálny stav skladu – porovnám, či si nezabudol odkliknúť nejaké vydanie.'}</div>
          ${isStockPage() ? '' : '<div class="row"><span class="btn primary" data-check-open>Otvoriť sklad</span><span class="btn" data-check-later>Neskôr</span></div>'}
        </div>` : '';
      // nečinný stav: malý pruh = rozšírenie na stránke beží; dá sa aj ručne vyhľadať
      body.innerHTML = `${noticeHtml()}${dueHtml}${pend ? `<div class="pend">
          <div class="pend-h">Nedokončený výdaj · ${esc(ago(pend.at))}</div>
          <div class="pend-n">${esc(fmt(pend.number))}</div>
          <div>PIN <span class="pin">${esc(pend.pin)}</span></div>
          <div class="row"><span class="btn primary" data-resume>Pokračovať</span><span class="btn deliv" data-delivered title="Zásielku si zákazníkovi vydal, len Regál to nezachytil – označí ju ako vydanú a odstráni z Regálu">Vydaná</span><span class="btn" data-dismiss title="Zákazník si zásielku nevzal">Nevydané</span></div>
        </div>` : ''}
        <div class="msg">Po zadaní PIN v Balíkove sa tu ukáže, kde je zásielka uložená.</div>
        <form class="row" data-manual><input data-manual-input placeholder="Číslo zásielky" style="flex:2;min-width:0;padding:8px 10px;border:1.5px solid #C3CBD6;border-radius:9px;font-size:14px">
        <button class="btn" style="flex:1">Hľadať</button></form>
        ${pinList.length ? `<span class="link" data-hist>Posledné PIN-y (${pinList.length})</span>` : ''}`;
      root.querySelector('[data-manual]').addEventListener('submit', (e) => {
        e.preventDefault();
        const n = normalize(root.querySelector('[data-manual-input]').value);
        if (n.length >= 5) { card.classList.remove('mini'); lookup(n, true); }
      });
      root.querySelector('[data-manual-input]').addEventListener('keydown', (e) => e.stopPropagation(), true);
      root.querySelector('[data-hist]')?.addEventListener('click', () => { view = 'history'; card.classList.remove('mini'); render(); });
      bindNotice();
      root.querySelector('[data-check-open]')?.addEventListener('click', () => {
        if (!openStockPage()) body.insertAdjacentHTML('afterbegin', '<div class="msg warn">Otvor v menu Balíkova „Aktuálny stav skladu“.</div>');
      });
      root.querySelector('[data-check-later]')?.addEventListener('click', () => { sessionStorage.setItem('regal-check-later', '1'); checkRun = null; render(); });
      if (due && !sessionStorage.getItem('regal-check-shown')) { sessionStorage.setItem('regal-check-shown', '1'); card.classList.remove('mini'); }
      if (pend) {
        root.querySelector('[data-resume]').addEventListener('click', () => resumePin(pend.pin));
        root.querySelector('[data-dismiss]').addEventListener('click', () => markPin(pend.number, 'dismissed'));
        root.querySelector('[data-delivered]').addEventListener('click', (e) => {
          e.currentTarget.textContent = 'Odstraňujem…'; e.currentTarget.style.pointerEvents = 'none';
          markDeliveredManually(pend.number);
        });
        const id = `${pend.pin}|${pend.at}`;
        if (pendShown !== id) { pendShown = id; card.classList.remove('mini'); }
      }
      return;
    }
    view = null;
    if (!state) { body.innerHTML = `<div class="msg">Hľadám v Regáli…</div>${cashHtml()}`; bindCash(); return; }
    if (!state.ok) {
      body.innerHTML = `<div class="msg ${state.auth ? 'warn' : 'err'}">${esc(state.error)}</div>
        ${state.auth ? '<div class="msg">Klikni na ikonu Regál vpravo hore v prehliadači a prihlás sa.</div>' : '<div class="row"><span class="btn" data-retry>Skúsiť znova</span></div>'}${cashHtml()}`;
      root.querySelector('[data-retry]')?.addEventListener('click', () => lookup(current, true));
      bindCash();
      return;
    }
    const p = state.parcel;
    const openUrl = `${state.appUrl}?q=${encodeURIComponent(current)}`;
    if (state.released) {
      body.innerHTML = `<div class="msg ${state.auto ? 'ok' : ''}">${state.auto ? 'Vydaná ✓ – automaticky odstránená z Regálu.' : 'Zásielka je odstránená z Regálu.'}</div>
        <div class="row"><span class="btn" data-undo title="Vrátiť zásielku do Regálu na pôvodné miesto">Späť</span></div>`;
      root.querySelector('[data-undo]').addEventListener('click', undoRelease);
      return;
    }
    if (state.ask) {
      body.innerHTML = `<div class="msg">Balíkovo sa po „Potvrdenie doručenia“ obnovilo. <b>Bola zásielka vydaná?</b></div>
        <div class="row"><span class="btn danger" data-release>Áno – odstrániť z Regálu</span><span class="btn" data-no>Nie</span></div>`;
      root.querySelector('[data-release]').addEventListener('click', releaseNow);
      root.querySelector('[data-no]').addEventListener('click', () => { current = null; state = null; cash = null; card.classList.add('mini'); render(); });
      return;
    }
    if (!p) {
      body.innerHTML = `<div class="msg warn">Táto zásielka v Regáli nie je – nemá zaznamenané miesto.</div>${cashHtml()}
        <div class="row"><a class="btn" href="${esc(openUrl)}" target="_blank" rel="noopener">Otvoriť Regál</a></div>`;
      bindCash();
      return;
    }
    const big = p.location === 'shelf' ? p.sector : p.location === 'allegro' ? 'Allegro' : p.slot ? String(p.slot) : p.location === 'table' ? 'Stôl' : 'Pred stolom';
    const whereTxt = p.slot && (p.location === 'table' || p.location === 'front') ? (p.location === 'table' ? 'Pracovný stôl · čierne číslo na balíku' : 'Pred stolom · modré číslo na balíku') : (LOC[p.location] || '');
    const bigStyle = p.slot && p.location === 'front' ? ' style="color:#1F4FD8"' : '';
    const relLabel = state.watching ? 'Čakám na potvrdenie…' : state.awaitRelease ? 'Vydaná? Odstrániť z Regálu' : 'Vydaná – odstrániť';
    body.innerHTML = `
      <div class="place${p.location === 'allegro' ? ' allegro' : ''}"><span class="big"${bigStyle}>${esc(big)}</span><span class="where">${esc(whereTxt)}</span></div>
      ${cashHtml()}
      ${miniMap(state.zones, p)}
      <div class="meta">${p.package_type === 'bag' ? 'Sáčok' : 'Krabica'}${p.created_at ? ` · uložená ${new Date(p.created_at).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}</div>
      ${p.note ? `<div class="note">${esc(p.note)}</div>` : ''}
      <div class="row">
        <span class="btn danger${state.awaitRelease && !state.watching ? ' pulse' : ''}" data-release title="Odstráni zásielku z Regálu (po vydaní zákazníkovi)">${relLabel}</span>
        <a class="btn" href="${esc(openUrl)}" target="_blank" rel="noopener">Otvoriť v Regáli</a>
      </div>`;
    root.querySelector('[data-release]').addEventListener('click', releaseNow);
    bindCash();
  }

  async function lookup(number, force = false) {
    if (!number) return;
    attachNumber(number);
    if (number === current && !force) return;
    current = number;
    state = null;
    if (hiddenFor === number) return;
    hiddenFor = null;
    card.classList.remove('mini');      // nájdená zásielka sa vždy ukáže rozbalená
    updateCash();
    show(); render();
    const r = await send({ type: 'lookup', number });
    if (current !== number) return;     // medzitým sa zobrazila iná zásielka
    state = r;
    render();
  }

  async function doRelease(auto) {
    const number = current, backup = state.parcel;
    const r = await send({ type: 'release', number });
    if (current !== number) return;
    if (!r.ok) { state = { ...state, ok: false, error: r.error }; render(); return; }
    state = { ...state, released: true, auto, backup, awaitRelease: true, watching: false, ask: false };
    markPin(number, 'delivered');
    card.classList.remove('mini'); render();
    clearTimeout(releasedTimer);
    // po chvíli okienko späť do pruhu (ak Balíkovo zásielku zo stránky odstránilo)
    releasedTimer = setTimeout(() => {
      if (current === number && state?.released && findNumber() !== number) { current = null; state = null; cash = null; card.classList.add('mini'); render(); }
    }, 30000);
  }

  async function releaseNow(e) {
    const btn = e.currentTarget;
    if (btn.hasAttribute('disabled')) return;
    btn.setAttribute('disabled', '');
    btn.textContent = 'Odstraňujem…';
    logDelivery(current, cash, true);
    await doRelease(false);
  }

  async function undoRelease() {
    const b = state.backup;
    const r = await send({ type: 'restore', parcel: b });
    if (!r.ok) { state = { ...state, ok: false, error: r.error }; render(); return; }
    state = { ...state, released: false, auto: false, parcel: b, awaitRelease: false };
    markPin(current, 'shown');
    render();
  }

  // ---------------------------------------------------------------- potvrdenie doručenia → odstránenie z Regálu
  const OK_RE = /(úspešn|uspesn|bola\s+(úspešne\s+)?(doručen|vydan|odovzdan|prevzat)|doručenie\s+(bolo\s+)?potvrden|zásielka\s+(bola\s+)?vydan)/i;
  const ERR_RE = /(chyb|error|nepodaril|zlyhal|neplatn|povinn|mus[ií]te|je\s+potrebn|vyplňte|označte|nie\s+je\s+možn|nemožno|neočakávan)/i;
  let confirmWatch = null;
  /** Záznam výdaja do denného prehľadu Regálu (dobierka = suma na vybratie, inak null). */
  function logDelivery(number, cashVal, manual = false) {
    if (!number) return;
    send({ type: 'logEvent', kind: 'delivery', site: 'sps', data: { numbers: [number], cash: cashVal > 0 ? cashVal : null, ...(manual ? { manual: true } : {}) } });
  }
  function watchConfirm(number) {
    confirmWatch?.stop();
    const started = Date.now(), path = location.pathname;
    const cashAt = current === number ? (cash ?? findCash()) : findCash();
    let okSeen = false, errSeen = false, goneAt = 0;
    const look = (t) => { if (!t) return; t = t.slice(0, 600); if (ERR_RE.test(t)) errSeen = true; else if (OK_RE.test(t)) okSeen = true; };
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'characterData') look(m.target.textContent);
        for (const n of m.addedNodes) look(n.nodeType === 3 ? n.textContent : (n.innerText || n.textContent));
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    sessionStorage.setItem('regal-confirm', JSON.stringify({ number, at: started }));
    const iv = setInterval(() => {
      const n = findNumber();
      if (n === number) goneAt = 0; else goneAt ||= Date.now();
      const loginShown = Boolean(document.querySelector('input[type="password"]'));
      let verdict = null;
      if (errSeen) verdict = 'error';
      else if (okSeen) verdict = 'ok';
      else if (goneAt && Date.now() - goneAt > 1200 && location.pathname === path && !loginShown) verdict = 'ok';
      else if (Date.now() - started > 15000) verdict = 'unknown';
      if (verdict) { stop(); onConfirmResult(number, verdict, cashAt); }
    }, 300);
    function stop() { mo.disconnect(); clearInterval(iv); confirmWatch = null; sessionStorage.removeItem('regal-confirm'); }
    confirmWatch = { stop };
  }

  async function onConfirmResult(number, verdict, cashAt = null) {
    const mine = current === number && state;
    if (mine) state.watching = false;
    if (verdict === 'error') { if (mine) state.awaitRelease = false; render(); return; }   // Balíkovo nahlásilo chybu → nič neodstraňujeme
    if (verdict === 'unknown') { render(); return; }                                     // neisté → tlačidlo „Vydaná? Odstrániť z Regálu“
    markPin(number, 'delivered');
    logDelivery(number, cashAt);
    if (!mine || !state.ok || !state.parcel || state.released) { if (mine) state.awaitRelease = false; render(); return; }
    await doRelease(true);
  }

  async function askAfterReload(number) {
    current = number; state = null; cash = null;
    card.classList.remove('mini'); show(); render();
    const r = await send({ type: 'lookup', number });
    if (current !== number) return;
    state = { ...r, ask: Boolean(r.ok && r.parcel), awaitRelease: Boolean(r.ok && r.parcel) };
    render();
  }

  // ---------------------------------------------------------------- sledovanie stránky
  let t = null;
  const check = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (noLookupPage()) return;
      const n = findNumber();
      if (n) lookup(n);
      updateCash();
    }, 250);
  };
  new MutationObserver(check).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value'] });
  document.addEventListener('input', check, true);
  // hodnotu políčka môže stránka nastaviť skriptom bez udalosti → občas skontrolujeme aj tak
  let goneSince = 0;
  setInterval(() => {
    if (document.visibilityState !== 'visible' || onSubmitPage()) return;
    if (noLookupPage()) {
      // na stránke skladu neukazujeme zásielku z predchádzajúcej stránky
      if (current && !(state && (state.released || state.awaitRelease))) { current = null; state = null; cash = null; card.classList.add('mini'); render(); }
      return;
    }
    const n = findNumber();
    if (n) { goneSince = 0; lookup(n); updateCash(); return; }
    // číslo zo stránky zmizlo (napr. po potvrdení doručenia) → okienko späť do pruhu „čakám“
    if (current && !(state && (state.released || state.awaitRelease))) {
      goneSince ||= Date.now();
      if (Date.now() - goneSince > 1500) { current = null; state = null; cash = null; goneSince = 0; card.classList.add('mini'); render(); }
    }
  }, 1200);
  let burst = null;
  const armBurst = () => {
    clearInterval(burst);
    let k = 0;
    burst = setInterval(() => { const n = findNumber(); if (n) { lookup(n); updateCash(); } if (++k > 40) clearInterval(burst); }, 300);
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button, input[type="submit"], [role="button"]');
    if (b && SHOW_RE.test(btnText(b))) { hiddenFor = null; rememberPin(pinInput()?.value); armBurst(); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const pi = pinInput();
    if (pi && e.target === pi) { hiddenFor = null; rememberPin(pi.value); armBurst(); }
  }, true);
  check();
  // v hlavnom okne ukážeme malý pruh „Regál · čakám na číslo zásielky“ – je vidieť, že rozšírenie beží
  const relevant = () => !onSubmitPage() && (/shipment-delivery|vydaj|delivery/i.test(location.pathname) || findLabels().length > 0 || Boolean(pinInput()));
  function showIdle() {
    if (!isTop || current) return;
    if (onSubmitPage()) { if (host.isConnected) host.remove(); return; }
    if (host.isConnected) return;
    const hiddenAt = Number(sessionStorage.getItem('regal-idle-hidden') || 0);
    const pend = pendingPin();
    const due = (checkDue() && !sessionStorage.getItem('regal-check-later')) || checkRun?.manual;
    if (hiddenAt && !(pend && pend.at > hiddenAt) && !due) return;
    if (!relevant() && !due) return;
    card.classList.add('mini'); show(); render();
  }
  Promise.all([loadPins(), loadCheck()]).then(() => { if (!current && host.isConnected) render(); });
  setTimeout(showIdle, 600);
  setInterval(showIdle, 2000);   // aplikácia Balíkova mení stránky bez načítania (SPA)
  setInterval(() => { if (document.visibilityState === 'visible') maybeRunCheck(); }, 1200);
  // na stránke skladu prepísať text v pruhu (z „otvor sklad“ na „porovnávam“)
  let wasStock = false;
  setInterval(() => {
    if (!isTop || current || !host.isConnected || !((checkDue() && !sessionStorage.getItem('regal-check-later')) || checkRun?.manual)) return;
    const s = isStockPage();
    if (s !== wasStock) { wasStock = s; if (view !== 'check') render(); }
  }, 1500);

  if (isTop) {
    // „Pokračovať“ z inej stránky Balíkova: po otvorení výdaja doplníme PIN
    let k = 0;
    const iv = setInterval(() => { if (tryResume() || ++k > 30) clearInterval(iv); }, 500);
    // Balíkovo sa obnovilo hneď po „Potvrdenie doručenia“ → opýtame sa
    let pc = null;
    try { pc = JSON.parse(sessionStorage.getItem('regal-confirm') || 'null'); } catch { /* nevadí */ }
    sessionStorage.removeItem('regal-confirm');
    if (pc?.number && Date.now() - pc.at < 90000) setTimeout(() => { if (!findNumber()) askAfterReload(pc.number); }, 1500);
  }

  // okno rozšírenia sa môže opýtať, či tu skript beží a čo našiel
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.type === 'ping') {
      const labels = findLabels().length;
      // vložené rámy z iných adries (aplikácia Balíkova môže bežať v ráme)
      const frames = [...new Set([...document.querySelectorAll('iframe[src]')].map((f) => { try { return new URL(f.src, location.href).origin; } catch { return null; } })
        .filter((o) => o && /^https?:/.test(o) && o !== location.origin))];
      reply({ ok: true, top: isTop, number: current, labels, url: location.href, frames });
    }
    if (msg?.type === 'usePin' && isTop) { resumePin(msg.pin); reply({ ok: true }); }
  });
  // políčko „Heslo“ (heslo.js) posiela PIN SPS sem – vpíše ho a ukáže zásielku
  if (isTop) window.__regalUsePin = (pin) => resumePin(pin);
  // … a pri „Enter = vydať“ sa pýta, čo je na stránke, a klikne „Potvrdenie doručenia“
  if (isTop) {
    window.__regalVydaj = {
      info() {
        const number = findNumber();
        const btn = number ? findButtons(CONFIRM_RE)[0] : null;
        return { number, cash: number ? findCash() : null, ready: Boolean(number && btn) };
      },
      confirm() {
        const b = findButtons(CONFIRM_RE)[0];
        if (!b) return false;
        b.click();
        return true;
      },
    };
  }

  // po „Potvrdenie doručenia“ v Balíkove: počkáme na výsledok a pri úspechu zásielku odstránime z Regálu
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button, a, input[type="button"], input[type="submit"], [role="button"]');
    if (!b || host.contains(b) || !CONFIRM_RE.test(btnText(b))) return;
    const number = findNumber() || current;   // rozhoduje číslo, ktoré je práve na stránke
    if (!number) return;
    if (number !== current) lookup(number);
    if (state && current === number) { state.awaitRelease = true; state.watching = true; card.classList.remove('mini'); render(); }
    watchConfirm(number);
  }, true);
})();
