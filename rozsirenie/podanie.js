// Regál – podanie: číslo zásielky naskenované mobilom (Regál → Podanie na Balíkovo)
// sa samo vpíše do políčka „Číslo zásielky“ na stránke Balíkova „Príjem od zákazníka“.
(() => {
  if (window.top !== window || window.__regalPodanie) return;
  window.__regalPodanie = true;

  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const isTextInput = (i) => i.tagName === 'TEXTAREA' || (i.tagName === 'INPUT' && !/^(hidden|checkbox|radio|submit|button|password|file|image|reset)$/i.test(i.type));
  const normalize = (s) => String(s || '').toUpperCase().replace(/[\s\-_.\/\\:#]/g, '');
  const fmt = (n) => (/^SK\d[0-9A-Z]{15}$/.test(n) ? `${n.slice(0, 6)} ${n.slice(6, 12)} ${n.slice(12)}` : n.replace(/(.{4})(?=.)/g, '$1 '));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NUM_LABEL = /č[ií]slo\s+z[aá]sielky/i;
  const SUBMIT = /^pr[ií]jem\s+od\s+z[aá]kazn[ií]ka$/i;
  const send = (msg) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false, error: chrome.runtime.lastError?.message || 'Rozšírenie neodpovedá.' })); }
    catch { resolve({ ok: false, error: 'Rozšírenie bolo aktualizované – obnov stránku (F5).' }); }
  });

  /** Políčko „Číslo zásielky“ na stránke príjmu. */
  function field() {
    const ins = [...document.querySelectorAll('input, textarea')].filter((i) => isTextInput(i) && visible(i) && !i.closest('#regal-podanie-host'));
    for (const i of ins) {
      const lab = [i.placeholder, i.getAttribute('aria-label'), i.name, i.id, ...[...(i.labels || [])].map(text)].join(' ');
      if (NUM_LABEL.test(lab)) return i;
    }
    for (const i of ins) {   // Material: popis je samostatný prvok v obale políčka
      for (let a = i.parentElement, k = 0; a && k < 4; a = a.parentElement, k++) {
        if (a.querySelectorAll('input, textarea').length === 1 && NUM_LABEL.test(text(a))) return i;
      }
    }
    return null;
  }
  /** Tlačidlo „Príjem od zákazníka“ pod políčkom (nie položka v ľavom menu). */
  function submitButton(inp) {
    const r0 = inp.getBoundingClientRect();
    const list = [...document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')].filter((b) => {
      if (b.closest('#regal-podanie-host, nav, aside, [role="navigation"]') || !visible(b) || !SUBMIT.test(text(b) || b.value || '')) return false;
      const r = b.getBoundingClientRect(), cx = r.left + r.width / 2;
      return r.top >= r0.top - 5 && cx >= r0.left - 60 && cx <= r0.right + 60;
    });
    list.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return list[0] || null;
  }
  const onPage = () => /submit-shipment/i.test(location.pathname) || Boolean(field() && submitButton(field()));

  function setValue(inp, v) {
    const proto = inp instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, v);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ---------------------------------------------------------------- panel
  const host = document.createElement('div');
  host.id = 'regal-podanie-host';
  host.style.cssText = 'all: initial; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483645;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, sans-serif; }
    .card { width: 420px; max-width: calc(100vw - 32px); background: #fff; color: #16203A; border-radius: 14px; box-shadow: 0 12px 34px -10px rgba(10,16,32,.45), 0 0 0 1px rgba(22,32,58,.12); overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: #16203A; color: #fff; font-size: 13px; }
    .head b { font-size: 13px; } .head span { flex: 1; opacity: .85; }
    .head button { all: unset; cursor: pointer; width: 22px; text-align: center; border-radius: 6px; }
    .body { padding: 10px 12px; display: grid; gap: 8px; }
    .st { font-size: 14px; line-height: 1.4; }
    .st.ok { color: #17845F; font-weight: 600; } .st.err { color: #C62F2F; } .st.warn { color: #9A5B00; }
    .num { font-size: 18px; font-weight: 800; letter-spacing: .02em; }
    label { display: flex; gap: 8px; align-items: center; font-size: 13px; color: #4B5670; cursor: pointer; }
    input { width: 16px; height: 16px; accent-color: #1F4FD8; }
    .log { font-size: 12px; color: #4B5670; }
    .mini .body { display: none; }
  </style>
  <div class="card">
    <div class="head"><b>Regál</b><span>podanie z mobilu</span><button data-mini title="Zbaliť / rozbaliť">▾</button></div>
    <div class="body">
      <div class="st" data-st>Čakám na sken z mobilu (Regál → Podanie na Balíkovo)…</div>
      <label><input type="checkbox" data-auto> Po vpísaní hneď kliknúť „Príjem od zákazníka“</label>
      <div class="log" data-log></div>
    </div>
  </div>`;
  const card = root.querySelector('.card');
  const st = root.querySelector('[data-st]');
  const autoBox = root.querySelector('[data-auto]');
  const logEl = root.querySelector('[data-log]');
  root.querySelector('[data-mini]').addEventListener('click', () => card.classList.toggle('mini'));
  let auto = false;   // predvolene klikáš sám; automatický klik sa dá zapnúť v paneli
  chrome.storage.local.get('podanieAuto').then((r) => { auto = r.podanieAuto === true; autoBox.checked = auto; }).catch(() => {});
  autoBox.addEventListener('change', () => { auto = autoBox.checked; chrome.storage.local.set({ podanieAuto: auto }).catch(() => {}); });

  const IDLE = 'Čakám na sken z mobilu (Regál → Podanie na Balíkovo)…';
  function status(html, kind = '') { st.innerHTML = html; st.className = `st ${kind}`; }
  const done = [];
  function log(n) { done.unshift(n); logEl.textContent = `Prijaté: ${done.slice(0, 6).map(fmt).join(' · ')}${done.length > 6 ? ' …' : ''}`; }

  // ---------------------------------------------------------------- výsledok príjmu na Balíkove
  // úspech: „Zásielka SK… bola úspešne prijatá, je uložená v sklade odberného miesta.“
  const OK_RE = /bola\s+úspešne\s+prijat/i;
  // každé úspešné podanie (aj písané rukou) → denný prehľad Regálu, každé číslo raz
  let submitted;
  try { submitted = new Set(JSON.parse(sessionStorage.getItem('regal-podane') || '[]')); } catch { submitted = new Set(); }
  function logSubmits() {
    for (const l of pageLines()) {
      if (!OK_RE.test(l)) continue;
      const num = (l.match(/[A-Za-z0-9]+/g) || []).find((t) => t.length >= 10 && t === t.toUpperCase() && (t.match(/\d/g) || []).length >= 4);
      if (!num || submitted.has(num)) continue;
      submitted.add(num);
      try { sessionStorage.setItem('regal-podane', JSON.stringify([...submitted].slice(-200))); } catch { /* nevadí */ }
      chrome.runtime.sendMessage({ type: 'logEvent', kind: 'submit', site: 'sps', data: { number: num } }).catch(() => {});
    }
  }
  const ERR_RE = /(chyb|nepodaril|neexistuj|nenájden|nebola\s+nájden|neplatn|nie\s+je\s+možn|nemožno|už\s+bola|zlyhal)/i;
  const pageLines = () => (document.body.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  function outcome(w) {
    const lines = pageLines().filter((l) => !w.before.has(l) || OK_RE.test(l));
    const ok = lines.find((l) => OK_RE.test(l) && normalize(l).includes(w.number));
    if (ok) return { ok: true, text: ok };
    const err = lines.find((l) => ERR_RE.test(l) && l.length < 300);
    return err ? { ok: false, text: err } : null;
  }

  // ---------------------------------------------------------------- spracovanie fronty
  let busy = false, waiting = null, lastErr = 0;
  async function tick() {
    if (busy || document.visibilityState !== 'visible') return;
    const page = onPage();
    if (!page) { if (host.isConnected) host.remove(); delete document.documentElement.dataset.regalPodanie; return; }
    document.documentElement.dataset.regalPodanie = '1';
    logSubmits();
    if (!host.isConnected) document.documentElement.append(host);
    const inp = field();
    if (!inp) return;
    if (waiting) {
      // čakáme na výsledok Balíkova (hláška o prijatí / chybe, políčko sa vyprázdni)
      const res = outcome(waiting);
      if (res?.ok) {
        log(waiting.number);
        status(`Prijatá ✓ <span class="num">${esc(fmt(waiting.number))}</span>`, 'ok');
        waiting = null;
        return;   // ďalšie číslo vpíšeme v ďalšom kroku
      }
      if (res && !res.ok) {
        if (!waiting.err) status(`Balíkovo hlási: <b>${esc(res.text)}</b><br>Oprav číslo alebo vymaž políčko – potom pokračujem ďalším.`, 'err');
        waiting.err = true;
        if (normalize(inp.value) !== waiting.number) waiting = null;   // používateľ políčko opravil / vymazal
        return;
      }
      if (normalize(inp.value) === waiting.number) {
        if (!auto && Date.now() - waiting.at > 2000) status(`Vpísané <span class="num">${esc(fmt(waiting.number))}</span><br>Klikni <b>Príjem od zákazníka</b>.`, 'ok');
        return;
      }
      if (Date.now() - waiting.at < 4000) return;   // hláška ešte nemusí byť na stránke
      log(waiting.number);
      waiting = null;
      status(IDLE);
    }
    if (inp.value.trim()) return;   // v políčku niečo je (píšeš ručne) → neprepisujeme
    busy = true;
    try {
      const r = await send({ type: 'queueNext' });
      if (!r.ok) {
        if (Date.now() - lastErr > 10000) { status(r.auth ? 'Prihlás sa v rozšírení Regál (ikona vpravo hore).' : esc(r.error), r.auth ? 'warn' : 'err'); lastErr = Date.now(); }
        return;
      }
      if (st.classList.contains('err') || st.classList.contains('warn')) status(IDLE);
      if (!r.item) return;
      // zabrať položku (aby sa to isté číslo nevpísalo dvakrát v dvoch kartách)
      const c = await send({ type: 'queueTake', id: r.item.id });
      if (!c.ok || !c.taken) return;
      const n = r.item.tracking_number;
      const f = field();
      if (!f || f.value.trim()) { await send({ type: 'queueReturn', id: r.item.id }); return; }
      const before = new Set(pageLines().filter((l) => !OK_RE.test(l) || !normalize(l).includes(n)));
      f.focus();
      setValue(f, n);
      waiting = { number: n, at: Date.now(), before };
      card.classList.remove('mini');
      status(`Vpísané <span class="num">${esc(fmt(n))}</span>${auto ? '' : '<br>Klikni <b>Príjem od zákazníka</b>.'}`, 'ok');
      if (auto) {
        setTimeout(() => {
          const ff = field(), b = ff && submitButton(ff);
          if (b && normalize(ff.value) === n) b.click();
        }, 500);
      }
    } finally { busy = false; }
  }
  setInterval(tick, 1500);
  setTimeout(tick, 400);
})();
