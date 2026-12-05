// Regál – štítok pre zásielku, ktorej kód nejde naskenovať.
// Mobil: odfotí etiketu → prečíta číslo (najprv čiarový / 2D kód z fotky, inak text pod kódom) → pošle na tlač.
// Počítač: okno „Regál – tlač štítkov“ (tlac.html) štítok vytlačí.
import { decodeCanvas } from './scanner.js';
import { recognize } from './tracking.js';
import { request as apiRequest } from './api.js';

const OCR_DIR = new URL('../vendor/tesseract/', import.meta.url).href;

/** Fotka → plátno (najdlhšia strana max px), otočenie podľa fotoaparátu robí prehliadač sám. */
async function toCanvas(file, max) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/** Čiarový alebo 2D kód priamo z fotky (dve veľkosti – niektoré kódy sa čítajú lepšie zmenšené). */
async function fromCode(file) {
  for (const max of [2200, 1200]) {
    const c = await toCanvas(file, max);
    const found = await decodeCanvas(c, { multi: true }).catch(() => []);
    for (const f of found) {
      const r = recognize(f.text, { strict: true });
      if (r.ok && r.rule !== 'packeta') return r.number;
    }
  }
  return null;
}

// ------------------------------------------------------------------ čítanie textu (Tesseract, uložený v Regáli)
let ocrWorker = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve;
    s.onerror = () => reject(new Error('Čítanie textu sa nepodarilo načítať – skontroluj pripojenie.'));
    document.head.append(s);
  });
}
async function getOcr() {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript(`${OCR_DIR}tesseract.min.js`);
  const w = await window.Tesseract.createWorker('eng', 1, {
    workerPath: `${OCR_DIR}worker.min.js`, corePath: OCR_DIR, langPath: OCR_DIR, gzip: true, logger: () => {},
  });
  await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ', preserve_interword_spaces: '0' });
  ocrWorker = w;
  return w;
}
/** Sivá a kontrastná kópia fotky – text sa číta istejšie. */
function prepare(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height), px = d.data;
  let lo = 255, hi = 0;
  const g = new Uint8ClampedArray(px.length / 4);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) { g[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000; if (g[j] < lo) lo = g[j]; if (g[j] > hi) hi = g[j]; }
  const span = Math.max(1, hi - lo);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) { const v = ((g[j] - lo) * 255) / span; px[i] = px[i + 1] = px[i + 2] = v; }
  ctx.putImageData(d, 0, 0);
  return c;
}
// tvary čísel, ktoré v texte hľadáme (bez medzier); poradie = dôveryhodnosť
const TEXT_RULES = [
  // čísla SPS nemajú písmená O a I (aby sa nepliedli s 0 a 1) → z textu ich čítame ako číslice
  { re: /SK[0-9OI][0-9A-Z]{15}/g, fix: (s) => `SK${s.slice(2).replace(/O/g, '0').replace(/I/g, '1')}`, sure: true },
  { re: /(?:JJD|JVGL)[0-9]{10,30}/g, sure: true },
  { re: /1Z[0-9A-Z]{16}/g, sure: true },
  { re: /[A-Z]{2}\d{9}[A-Z]{2}/g, sure: true },
];
/** Z riadkov textu vyberie čísla zásielok: [{ number, conf, sure }]. */
export function numbersFromText(lines) {
  const out = new Map();
  for (const { text, conf } of lines) {
    const flat = String(text).toUpperCase().replace(/[^A-Z0-9]/g, '');
    for (const rule of TEXT_RULES) {
      for (const m of flat.matchAll(rule.re)) {
        const n = rule.fix ? rule.fix(m[0]) : m[0];
        const r = recognize(n, { strict: true });
        if (!r.ok) continue;
        const prev = out.get(r.number);
        if (!prev || prev.conf < conf) out.set(r.number, { number: r.number, conf, sure: rule.sure });
      }
    }
  }
  return [...out.values()].sort((a, b) => b.conf - a.conf);
}
async function fromText(file) {
  const w = await getOcr();
  const c = prepare(await toCanvas(file, 1800));
  const { data } = await w.recognize(c, {}, { text: true, blocks: true });
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const confs = (l.words || []).map((x) => x.confidence);
    lines.push({ text: l.text, conf: confs.length ? Math.min(...confs) : l.confidence || 0 });
  }
  if (!lines.length && data.text) data.text.split('\n').forEach((t) => lines.push({ text: t, conf: data.confidence || 0 }));
  return numbersFromText(lines);
}

/**
 * Prečíta číslo zásielky z fotky etikety.
 * → { number, source: 'photo' | 'text', sure, others: [čísla] } alebo { number: null }
 */
export async function readLabelPhoto(file, onStage = () => {}) {
  onStage('code');
  const code = await fromCode(file);
  if (code) return { number: code, source: 'photo', sure: true, others: [] };
  onStage('text');
  const found = await fromText(file);
  if (!found.length) return { number: null };
  const best = found[0];
  // isté = jediné číslo, známy tvar a text sa čítal s vysokou istotou
  const sure = best.sure && best.conf >= 80 && found.length === 1;
  return { number: best.number, source: 'text', sure, others: found.slice(1).map((x) => x.number) };
}

// ------------------------------------------------------------------ fronta tlače
export async function queueLabel(number, source) {
  const rows = await apiRequest('/rest/v1/regal_print_queue', { method: 'POST', body: { tracking_number: number, source }, headers: { Prefer: 'return=representation' } });
  return rows?.[0] || null;
}
/** Počká, kým počítač štítok vytlačí. → true (vytlačené) / false (zatiaľ nie) */
export async function waitPrinted(id, ms = 25000, isCancelled = () => false) {
  const end = Date.now() + ms;
  while (Date.now() < end && !isCancelled()) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const rows = await apiRequest(`/rest/v1/regal_print_queue?select=printed_at&id=eq.${encodeURIComponent(id)}`);
      if (rows?.[0]?.printed_at) return true;
    } catch { /* skúsi znova */ }
  }
  return false;
}
