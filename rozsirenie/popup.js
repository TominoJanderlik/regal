// Regál – okno rozšírenia: prihlásenie a zapnutie na aktuálnej stránke
const $ = (s) => document.querySelector(s);
const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (x) => r(x || { ok: false, error: chrome.runtime.lastError?.message })));
let tab = null, origin = null;

async function refresh() {
  const st = await send({ type: 'status' });
  $('#login').hidden = Boolean(st.email);
  $('#account').hidden = !st.email;
  $('#email').textContent = st.email || '';
  $('#sites').innerHTML = st.sites?.length ? st.sites.map((s) => `<li>${s.replace(/^https?:\/\//, '')}</li>`).join('') : '<li>žiadne</li>';
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { origin = new URL(tab.url).origin; } catch { origin = null; }
  const web = origin && /^https?:/.test(origin);
  $('#site').textContent = web ? origin.replace(/^https?:\/\//, '') : 'Adresu tejto stránky rozšírenie nevidí – klikni na ikonu Regál priamo na stránke.';
  // Balíkovo (ps.sps-sro.sk) je zapnuté natrvalo priamo v rozšírení
  const builtin = (chrome.runtime.getManifest().content_scripts || []).flatMap((c) => c.matches).map((m) => m.replace(/\/\*$/, ''));
  const isBuiltin = web && builtin.includes(origin);
  const on = web && (isBuiltin || st.sites?.includes(origin));
  $('#enable').hidden = !web || on;
  $('#disable').hidden = !on || isBuiltin;
  if (isBuiltin) { $('#site-msg').className = 'ok'; $('#site-msg').textContent = 'Balíkovo – zapnuté automaticky ✓'; }
  // diagnostika: beží skript na tejto karte a vidí číslo zásielky?
  $('#diag').textContent = '';
  if (on && tab?.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'ping' }, (r) => {
      const d = $('#diag');
      if (chrome.runtime.lastError || !r) { d.className = 'err'; d.textContent = 'Na tejto karte zatiaľ nebeží – obnov stránku (F5).'; return; }
      d.className = 'ok';
      d.textContent = r.number ? `Beží ✓ · nájdené číslo ${r.number}` : `Beží ✓ · čaká na číslo zásielky${r.labels ? '' : ' (štítok „Číslo zásielky“ zatiaľ nevidím)'}`;
      // ak je obsah stránky vo vloženom ráme z inej adresy, treba zapnúť aj ten
      const box = $('#frames');
      box.innerHTML = '';
      for (const fo of r.frames || []) {
        if (st.sites?.includes(fo)) continue;
        const b = document.createElement('button');
        b.textContent = `Zapnúť aj pre vložený rám ${fo.replace(/^https?:\/\//, '')}`;
        b.style.width = '100%';
        b.addEventListener('click', async () => {
          if (!(await chrome.permissions.request({ origins: [`${fo}/*`] }))) return;
          await send({ type: 'enableSite', origin: fo, tabId: tab.id });
          $('#site-msg').className = 'ok'; $('#site-msg').textContent = 'Zapnuté. Obnov stránku (F5).';
          refresh();
        });
        box.append(b);
      }
    });
  }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-msg').textContent = 'Prihlasujem…';
  const f = e.target;
  const r = await send({ type: 'login', email: f.email.value.trim(), password: f.password.value });
  $('#login-msg').textContent = r.ok ? '' : r.error;
  if (r.ok) { f.reset(); refresh(); }
});
$('#logout').addEventListener('click', async () => { await send({ type: 'logout' }); refresh(); });

$('#enable').addEventListener('click', async () => {
  // povolenie musí potvrdiť používateľ – rozšírenie nečíta žiadne iné stránky
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (!granted) { $('#site-msg').textContent = 'Povolenie nebolo udelené.'; return; }
  const r = await send({ type: 'enableSite', origin, tabId: tab.id });
  $('#site-msg').className = r.ok ? 'ok' : 'err';
  $('#site-msg').textContent = r.ok ? 'Zapnuté. Okienko sa ukáže po zobrazení čísla zásielky.' : r.error;
  refresh();
});
$('#disable').addEventListener('click', async () => {
  await send({ type: 'disableSite', origin });
  $('#site-msg').className = '';
  $('#site-msg').textContent = 'Vypnuté. Obnov stránku (F5).';
  refresh();
});

// posledné PIN-y z výdaja (ukladá ich okienko na Balíkove)
const ST = { shown: 'nedokončený', delivered: 'vydaná ✓', dismissed: 'nevydaná' };
const fmtNum = (n) => (/^SK\d[0-9A-Z]{15}$/.test(n) ? `${n.slice(0, 6)} ${n.slice(6, 12)} ${n.slice(12)}` : n);
const escH = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function renderExpiry() {
  const { expiryInfo: x } = await chrome.storage.local.get('expiryInfo');
  const el = $('#exp');
  if (!x) { el.textContent = 'Otvor na Balíkove „Aktuálny stav skladu“ – lehoty sa pošlú do Regálu.'; return; }
  const when = new Date(x.at).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (x.error) { el.className = 'err'; el.textContent = `${when}: nepodarilo sa uložiť (${x.error}).`; return; }
  if (!x.found) {
    el.className = 'err';
    el.textContent = `${when}: v sklade som lehotu pri zásielkach nenašiel. Pošli Claudovi screenshot stránky skladu.${x.headers?.length ? ` Stĺpce: ${x.headers.join(', ')}` : ''}`;
    return;
  }
  el.className = 'ok';
  el.textContent = `${when}: ${x.found} zásielok s lehotou, ${x.expired} po lehote.`;
}

async function renderPins() {
  const { pins = [] } = await chrome.storage.local.get('pins');
  const list = pins.filter((x) => x?.pin && Date.now() - x.at < 21 * 864e5);
  const box = $('#pins');
  if (!list.length) { box.innerHTML = '<p>Zatiaľ žiadne.</p>'; return; }
  const onBalikovo = /^https:\/\/ps\.sps-sro\.sk\//.test(tab?.url || '');
  box.innerHTML = list.map((x, i) => `<div class="prow"><div class="pinfo"><b>${x.number ? escH(fmtNum(x.number)) : 'číslo sa nezobrazilo'}</b>${escH(new Date(x.at).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${ST[x.status] || ''}</div>
    <span class="pin">${escH(x.pin)}</span>${onBalikovo ? `<button data-use="${i}">Použiť</button>` : ''}</div>`).join('');
  box.querySelectorAll('[data-use]').forEach((b) => b.addEventListener('click', () => {
    chrome.tabs.sendMessage(tab.id, { type: 'usePin', pin: list[Number(b.dataset.use)].pin }, () => { void chrome.runtime.lastError; window.close(); });
  }));
}

refresh().then(renderPins).then(renderExpiry);
