// Regál – jedno políčko na heslo zákazníka, stále hore na Balíkove aj na Packete.
// 6 znakov = PIN SPS → Balíkovo (Výdaj zákazníkovi, vpíše PIN a ukáže zásielku),
// 5 znakov = heslo Packety → admin.packeta.com (vpíše do „Zadajte heslo“, ďalej Packeta sama).
// Výdaj vždy potvrdzuje používateľ.
(() => {
  if (window.top !== window || window.__regalHeslo) return;
  window.__regalHeslo = true;

  const SPS_LEN = 6, PACKETA_LEN = 5;
  const NAME = { sps: 'SPS', packeta: 'Packeta' };
  const COLOR = { sps: '#EC832E', packeta: '#D62E14' };
  const isPacketa = location.hostname === 'admin.packeta.com' || document.documentElement.dataset.regalPacketaTest === '1';
  const site = isPacketa ? 'packeta' : 'sps';
  const clean = (s) => String(s || '').replace(/\s+/g, '');
  const targetOf = (pin) => (pin.length === SPS_LEN ? 'sps' : pin.length === PACKETA_LEN ? 'packeta' : null);
  let packetaHome = 'https://admin.packeta.com/';
  chrome.storage.local.get('config').then((r) => { if (r.config?.hesloSites?.packeta?.open) packetaHome = r.config.hesloSites.packeta.open; }).catch(() => {});

  // ---------------------------------------------------------------- vpísanie na tejto stránke
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  /** Udalosť klávesu aj so starými kódmi (keyCode / which / charCode), ktoré čítajú staršie stránky. */
  function keyEvent(type, ch) {
    const up = ch.toUpperCase();
    const code = /[0-9]/.test(ch) ? `Digit${ch}` : /[A-Z]/.test(up) && up.length === 1 ? `Key${up}` : '';
    const kc = type === 'keypress' ? ch.charCodeAt(0) : up.charCodeAt(0);
    // kódy treba dať priamo do udalosti – vlastnosti pridané neskôr stránka (iný „svet“ skriptov) nevidí
    return new KeyboardEvent(type, { key: ch, code, keyCode: kc, which: kc, charCode: type === 'keypress' ? kc : 0, bubbles: true, cancelable: true });
  }
  /** Napíše text do políčka po znakoch (stránka to vidí ako písanie z klávesnice). */
  function typeInto(inp, text) {
    inp.focus();
    setter.call(inp, '');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    let v = '';
    for (const ch of text) {
      v += ch;
      inp.dispatchEvent(keyEvent('keydown', ch));
      inp.dispatchEvent(keyEvent('keypress', ch));
      setter.call(inp, v);
      inp.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
      inp.dispatchEvent(keyEvent('keyup', ch));
    }
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const shown = (el) => el && !el.disabled && el.type !== 'hidden' && el.getClientRects().length > 0;
  function packetaInput() {
    const ins = [...document.querySelectorAll('input')].filter((i) => shown(i) && !i.closest('#regal-heslo-host'));
    return ins.find((i) => /zadajte\s+heslo/i.test(i.placeholder || ''))
      || ins.find((i) => /^(text|search)?$/.test(i.getAttribute('type') || '') && /zadajte\s+heslo/i.test(i.closest('form, div')?.parentElement?.textContent || ''))
      || null;
  }
  /** Packeta: vpíše heslo do „Zadajte heslo“; ak tu políčko nie je (iná stránka), prejde na úvod. */
  function fillPacketa(pin, k = 0, mayLeave = true) {
    const inp = packetaInput();
    if (inp) { typeInto(inp, pin); return; }
    if (k < 4 || (!mayLeave && k < 40)) { setTimeout(() => fillPacketa(pin, k + 1, mayLeave), 250); return; }
    if (!mayLeave) return;
    sessionStorage.setItem('regal-heslo-packeta', JSON.stringify({ pin, at: Date.now() }));
    location.href = packetaHome;
  }
  /** SPS: PIN vpíše a „Zobraziť informácie“ stlačí hlavná časť rozšírenia (pozná stránku výdaja). */
  function useSps(pin, k = 0) {
    if (typeof window.__regalUsePin === 'function') { window.__regalUsePin(pin); return; }
    if (k < 40) setTimeout(() => useSps(pin, k + 1), 150);
  }
  const apply = (pin) => (site === 'sps' ? useSps(pin) : fillPacketa(pin));

  // heslo poslané z druhej stránky
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.type === 'hesloApply' && msg.target === site) { apply(msg.pin); reply({ ok: true }); }
  });
  // heslo, ktoré čaká na načítanie tejto stránky
  chrome.storage.local.get('hesloPending').then(({ hesloPending: p }) => {
    if (!p) return;
    if (Date.now() - p.at > 60000) { chrome.storage.local.remove('hesloPending'); return; }
    if (p.target !== site) return;
    chrome.storage.local.remove('hesloPending');
    if (site === 'sps') useSps(p.pin); else fillPacketa(p.pin, 0, false);
  }).catch(() => {});
  try {
    const r = JSON.parse(sessionStorage.getItem('regal-heslo-packeta') || 'null');
    sessionStorage.removeItem('regal-heslo-packeta');
    if (r && site === 'packeta' && Date.now() - r.at < 60000) fillPacketa(r.pin, 0, false);
  } catch { /* nevadí */ }

  // ---------------------------------------------------------------- políčko
  const host = document.createElement('div');
  host.id = 'regal-heslo-host';
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483646; left: 0; top: 0;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, sans-serif; }
    .bar { display: flex; align-items: center; gap: 8px; padding: 5px 8px 5px 4px; background: #16203A; color: #fff; border-radius: 12px;
      box-shadow: 0 8px 24px -8px rgba(10,16,32,.55), 0 0 0 1px rgba(255,255,255,.08); }
    .grip { cursor: grab; padding: 4px 2px 4px 6px; opacity: .55; font-size: 14px; letter-spacing: -2px; user-select: none; }
    .grip:active { cursor: grabbing; }
    b { font-size: 13px; font-weight: 700; }
    .to { min-width: 118px; font-size: 12.5px; color: #B8C0D0; white-space: nowrap; }
    .to b { font-size: 13.5px; }
    .ok { color: #7BE0B0; font-weight: 700; } .err { color: #FFB4A8; font-weight: 600; white-space: normal; max-width: 260px; }
    .shake { animation: sh .3s; } @keyframes sh { 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
  </style>
  <div class="bar" title="Heslo zákazníka: 6 znakov = SPS (Balíkovo), 5 znakov = Packeta. Enter = vyhľadať.">
    <span class="grip" data-grip title="Potiahni a presuň">⋮⋮</span><b>Heslo</b>
    <slot></slot>
    <span class="to" data-to></span>
  </div>`;
  const bar = root.querySelector('.bar');
  // Políčko je bežný prvok stránky (nie skrytý v tieni): stránka tak vie, že sa píše do políčka,
  // a jej čítačka skenera si písmená nezoberie. Vzhľad je napevno, aby ho štýly stránky nezmenili.
  const inp = document.createElement('input');
  inp.setAttribute('data-in', '');
  inp.setAttribute('autocomplete', 'off');
  inp.setAttribute('spellcheck', 'false');
  inp.setAttribute('aria-label', 'Heslo zákazníka – 5 znakov Packeta, 6 znakov SPS');
  inp.maxLength = 14;
  inp.placeholder = 'heslo';
  const INP_CSS = 'all: initial; box-sizing: border-box; display: inline-block; width: 150px; height: 32px; margin: 0; padding: 0 10px; border-radius: 8px; '
    + 'border: 2px solid BORDER; background: #fff; color: #16203A; font: 700 19px ui-monospace, Consolas, monospace; letter-spacing: 2px; '
    + 'line-height: 28px; text-transform: none; box-shadow: none; outline: none; cursor: text; vertical-align: middle;';
  const inpStyle = (focus) => inp.setAttribute('style', INP_CSS.replace('BORDER', focus ? '#6C8DFF' : '#fff'));
  inpStyle(false);
  inp.addEventListener('focus', () => inpStyle(true));
  inp.addEventListener('blur', () => inpStyle(false));
  // nápoveda v prázdnom políčku drobným svetlým písmom (aby nevyzerala ako napísané heslo)
  const ph = document.createElement('style');
  ph.textContent = "#regal-heslo-host > input::placeholder { font: 400 13px 'Segoe UI', system-ui, sans-serif; letter-spacing: 0; color: #9AA3B5; opacity: 1; }";
  host.append(ph, inp);
  const to = root.querySelector('[data-to]');
  let flashTimer = null;

  function hint() {
    if (flashTimer) return;
    const pin = clean(inp.value);
    const t = targetOf(pin);
    to.className = 'to';
    if (!pin) to.innerHTML = `${PACKETA_LEN} = Packeta · ${SPS_LEN} = SPS`;
    else if (t) to.innerHTML = `→ <b style="color:${COLOR[t]}">${NAME[t]}</b> &nbsp;Enter ↵`;
    else to.textContent = `${pin.length} ${pin.length === 1 ? 'znak' : pin.length < 5 ? 'znaky' : 'znakov'}`;
  }
  function flash(html, kind) {
    clearTimeout(flashTimer);
    to.className = `to ${kind}`;
    to.innerHTML = html;
    if (kind === 'err') { bar.classList.remove('shake'); void bar.offsetWidth; bar.classList.add('shake'); }
    flashTimer = setTimeout(() => { flashTimer = null; hint(); }, kind === 'err' ? 4000 : 2500);
  }
  async function go() {
    const pin = clean(inp.value);
    if (!pin) return;
    const t = targetOf(pin);
    if (!t) { flash(`Heslo má ${PACKETA_LEN} znakov (Packeta) alebo ${SPS_LEN} (SPS) – toto má ${pin.length}.`, 'err'); return; }
    inp.value = '';
    if (t === site) { apply(pin); flash(`→ ${NAME[t]} ✓`, 'ok'); return; }
    try {
      const r = await chrome.runtime.sendMessage({ type: 'routePin', target: t, pin });
      if (!r?.ok) throw new Error(r?.error || 'neznáma chyba');
      flash(`→ ${NAME[t]} ✓`, 'ok');
    } catch (e) {
      inp.value = pin;
      flash(`Na ${NAME[t]} som heslo neposlal: ${String(e.message || e).replace(/[<>&]/g, '')}`, 'err');
    }
  }
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();   // stránka (napr. čítačka skenera) nemá reagovať na písanie hesla
    if (e.key === 'Enter') { e.preventDefault(); go(); } else if (e.key === 'Escape') { inp.value = ''; hint(); }
  });
  for (const type of ['keyup', 'keypress']) inp.addEventListener(type, (e) => e.stopPropagation());
  inp.addEventListener('input', (e) => { e.stopPropagation(); if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; } hint(); });

  // ---------------------------------------------------------------- poloha (dá sa presunúť, pamätá sa pre každú stránku)
  let pos = null;
  function place() {
    const w = host.offsetWidth || 330, h = host.offsetHeight || 44;
    const p = pos || (site === 'sps' ? { x: Math.round(innerWidth / 2 - w / 2), y: 6 } : { x: 16, y: innerHeight - h - 16 });
    const x = Math.max(0, Math.min(innerWidth - w, p.x)), y = Math.max(0, Math.min(innerHeight - h, p.y));
    host.style.left = `${x}px`; host.style.top = `${y}px`;
  }
  root.querySelector('[data-grip]').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const r = host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => { pos = { x: ev.clientX - dx, y: ev.clientY - dy }; place(); };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      chrome.storage.local.get('hesloPos').then((s) => chrome.storage.local.set({ hesloPos: { ...(s.hesloPos || {}), [site]: pos } })).catch(() => {});
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  addEventListener('resize', place);
  chrome.storage.local.get('hesloPos').then((s) => { pos = s.hesloPos?.[site] || null; place(); }).catch(() => {});

  const mount = () => { if (!host.isConnected) { document.documentElement.append(host); hint(); place(); } };
  mount();
  setInterval(mount, 2000);   // stránka si niekedy prekreslí celé telo
})();
