// Regál – tlač štítkov na počítači: berie štítky poslané z mobilu (Štítok z fotky) a tlačí ich na pásku 62 mm.
// Bez okna tlače tlačí, keď je okno spustené cez odkaz „Regál – tlač štítkov“ (Edge s --kiosk-printing, vlastný profil).
import { request as apiRequest } from './api.js';
import { getSession, signIn, onSessionChange } from './auth.js';
import { code128Widths, code128Svg } from './code128.js';
import { formatNumber } from './tracking.js';

const POLL_MS = 2000;
const MAX_AGE_MIN = 10;           // staršie úlohy (napr. z včera) sa už netlačia
const main = document.querySelector('[data-main]');
const area = document.getElementById('print-area');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (t) => new Date(t).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
let recent = [];                  // posledné vytlačené v tomto okne
let busy = false, lastOk = 0, lastErr = '';

/** Štítok: čiarový kód Code 128 (modul 3 alebo 2 body tlačiarne 300 dpi – podľa dĺžky čísla) + číslo. */
export function labelHtml(code, caption) {
  const modules = code128Widths(code).reduce((a, b) => a + b, 0) + 20;
  const module = modules * 0.254 <= 56 ? 0.254 : 0.1693;
  return `<div class="lbl">${code128Svg(code, { module, height: 14, quiet: 10 })}<div class="num">${esc(caption)}</div></div>`;
}
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
async function printLabel(code, caption) {
  area.innerHTML = labelHtml(code, caption);
  await frame();
  window.print();
  window.__regalPrinted = (window.__regalPrinted || 0) + 1;
}

function stateHtml() {
  if (lastErr) return `<div class="state" data-s="err" data-state><span class="dot"></span><span>Bez spojenia s Regálom – skúšam znova… <span class="muted">${esc(lastErr)}</span></span></div>`;
  return `<div class="state" data-s="ok" data-state><span class="dot"></span><span>Pripravené – čakám na štítky z mobilu</span></div>`;
}
function render() {
  if (!getSession()) {
    main.innerHTML = `<div class="card"><h2>Prihlásenie do Regálu</h2>
      <form data-login><input name="email" type="email" autocomplete="username" placeholder="E-mail" required>
      <input name="password" type="password" autocomplete="current-password" placeholder="Heslo" required>
      <p class="err" data-err></p><button class="btn primary" type="submit">Prihlásiť sa</button></form>
      <p class="note">Prihlás sa rovnakým účtom ako v Regáli na mobile. Stačí raz – okno si to zapamätá.</p></div>`;
    main.querySelector('[data-login]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try { await signIn(f.email.value.trim(), f.password.value); render(); } catch (err) { f.querySelector('[data-err]').textContent = err.message || String(err); }
    });
    return;
  }
  main.innerHTML = `${stateHtml()}
    <div class="card"><h2>Posledné štítky</h2>${recent.length ? `<ul class="list">${recent.map((r) => `<li><span class="muted">${esc(hm(r.at))}</span><code>${esc(formatNumber(r.number))}</code></li>`).join('')}</ul>
      <div class="preview" style="margin-top:8px">${labelHtml(recent[0].number, formatNumber(recent[0].number))}</div>` : '<p class="muted">Zatiaľ nič. Na mobile v Regáli ťukni na ikonu tlačiarne hore a odfoť etiketu.</p>'}</div>
    <div class="card"><h2>Nastavenie</h2>
      <p class="note">Okno nechaj otvorené (môže byť aj v rohu obrazovky). Štítky sa tlačia samy, keď je otvorené cez odkaz <b>Regál – tlač štítkov</b>.
      Ak sa pri tlači ukáže okno tlače, otvor ho cez odkaz <b>Regál – tlač štítkov (nastavenie)</b>, vytlač skúšobný štítok na Brother QL-700, papier 62 mm × 29 mm, okraje Žiadne – a potom zase cez bežný odkaz.</p>
      <p style="margin:8px 0 0"><button class="btn" type="button" data-test>Vytlačiť skúšobný štítok</button></p></div>`;
  main.querySelector('[data-test]').addEventListener('click', () => printLabel('TEST1234', 'SKÚŠOBNÝ ŠTÍTOK'));
}
function updateState() {
  const el = main.querySelector('[data-state]');
  if (el) el.outerHTML = stateHtml();
}

async function poll() {
  if (busy || !getSession()) return;
  busy = true;
  try {
    const since = new Date(Date.now() - MAX_AGE_MIN * 60000).toISOString();
    const jobs = await apiRequest(`/rest/v1/regal_print_queue?select=id,tracking_number,source,created_at&printed_at=is.null&created_at=gte.${encodeURIComponent(since)}&order=created_at.asc&limit=5`);
    if (lastErr) { lastErr = ''; updateState(); }
    lastOk = Date.now();
    for (const j of jobs || []) {
      // úlohu si „zoberie“ – keby bolo otvorených viac okien, vytlačí ju iba jedno
      const got = await apiRequest(`/rest/v1/regal_print_queue?id=eq.${encodeURIComponent(j.id)}&printed_at=is.null`, {
        method: 'PATCH', body: { printed_at: new Date().toISOString() }, headers: { Prefer: 'return=representation' },
      });
      if (!got?.length) continue;
      await printLabel(j.tracking_number, formatNumber(j.tracking_number));
      recent = [{ number: j.tracking_number, at: Date.now() }, ...recent].slice(0, 8);
      render();
    }
  } catch (e) {
    const msg = e.message || String(e);
    if (msg !== lastErr) { lastErr = msg; if (e.kind === 'auth') render(); else updateState(); }
  } finally { busy = false; }
}

onSessionChange(() => render());
render();
setInterval(poll, POLL_MS);
poll();
