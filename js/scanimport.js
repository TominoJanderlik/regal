// Spracovanie kódov zo skenera v poradí, ako boli naskenované:
// štítok police (REGAL-A1, REGAL-STOL, …) nastaví miesto, nasledujúce zásielky sa uložia tam.
import { recognize } from './tracking.js';
import { SECTORS } from './config.js';
import { quadPoint } from './geometry.js';

export const LABEL_PREFIX = 'REGAL-';

/** Štítky na tlač: kód v čiarovom kóde a nápis. */
export const LABELS = [
  ...SECTORS.map((s) => ({ key: s, code: `${LABEL_PREFIX}${s}`, title: s, location: 'shelf', sector: s })),
  { key: 'STOL', code: `${LABEL_PREFIX}STOL`, title: 'STÔL', location: 'table', sector: null },
  { key: 'PRED', code: `${LABEL_PREFIX}PRED`, title: 'PRED STOLOM', location: 'front', sector: null },
  { key: 'ALLEGRO', code: `${LABEL_PREFIX}ALLEGRO`, title: 'ALLEGRO', location: 'allegro', sector: null },
];

const ALIASES = { PREDSTOLOM: 'PRED', 'PRED-STOLOM': 'PRED', STÔL: 'STOL', ALEGRO: 'ALLEGRO' };

/** REGAL-xxx → miesto, inak null. Vracia { unknown: true }, ak má predponu, ale miesto neexistuje. */
export function parseLabel(raw) {
  const c = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!c.startsWith(LABEL_PREFIX)) return null;
  let key = c.slice(LABEL_PREFIX.length);
  key = ALIASES[key] || key;
  const l = LABELS.find((x) => x.key === key);
  return l ? { location: l.location, sector: l.sector, title: l.title, key: l.key } : { unknown: true, code: c };
}

export const isPacketa = (n) => /^Z\d{10}$/.test(n);

export function placeText(p) {
  if (!p) return 'bez miesta';
  if (p.location === 'shelf') return `Polica ${p.sector}`;
  return { table: 'Pracovný stôl', front: 'Pred stolom', allegro: 'Allegro polica' }[p.location] || p.location;
}

/**
 * @param scans   [{ code, time }] v poradí skenovania
 * @param opts    { getParcel(n) → existujúca zásielka | null, zones }
 * @returns plán: items (na uloženie), unplaced (pred prvým štítkom), ignored, labelsSeen, packetaCount
 */
export function planImport(scans, { getParcel = () => null, zones } = {}) {
  let current = null;
  const byNumber = new Map();
  const unplaced = new Map();
  const ignored = [];
  let labelsSeen = 0;
  let packetaCount = 0;

  for (const s of scans) {
    const label = parseLabel(s.code);
    if (label) {
      if (label.unknown) { ignored.push({ code: s.code, reason: 'neznámy štítok Regálu', kind: 'label' }); continue; }
      current = label;
      labelsSeen++;
      continue;
    }
    const rec = recognize(s.code, { strict: true });
    if (!rec.ok) {
      ignored.push({ code: s.code, reason: rec.reason || 'nie je číslo zásielky', kind: 'unknown' });
      continue;
    }
    const n = rec.number;
    if (isPacketa(n)) {
      packetaCount++;
      ignored.push({ code: n, reason: 'Packeta zásielka – patrí do Packety', kind: 'packeta' });
      continue;
    }
    if (!current) {
      const u = unplaced.get(n) || { number: n, scans: 0, time: s.time };
      u.scans++;
      unplaced.set(n, u);
      continue;
    }
    unplaced.delete(n);   // neskôr naskenovaná pod štítkom → má miesto
    const prev = byNumber.get(n);
    const item = prev || { number: n, scans: 0, places: [] };
    item.scans++;
    item.places.push(current.key);
    item.target = current;
    item.time = s.time;
    byNumber.set(n, item);
  }

  const items = [...byNumber.values()].map((it) => {
    const ex = getParcel(it.number);
    let status = 'new';
    if (ex) {
      const same = ex.location === it.target.location && (ex.location !== 'shelf' || ex.sector === it.target.sector);
      status = same ? 'same' : 'move';
    }
    return {
      number: it.number,
      location: it.target.location,
      sector: it.target.sector,
      key: it.target.key,
      title: it.target.title,
      scans: it.scans,
      changedPlace: new Set(it.places).size > 1,
      status,
      from: ex ? placeText(ex) : null,
      package_type: ex?.package_type || 'box',
      note: ex?.note || '',
      time: it.time,
    };
  });

  return { items, unplaced: [...unplaced.values()], ignored, labelsSeen, packetaCount, total: scans.length };
}

/**
 * Body na stole / pred stolom rozloží do mriežky vnútri zóny, aby sa neprekrývali.
 * startIndex = koľko zásielok už v zóne leží (nové idú za ne).
 */
export function gridPoint(quad, index, { cols = 4, rows = 5 } = {}) {
  const k = index % (cols * rows);
  const shift = Math.floor(index / (cols * rows)) * 0.07;   // ďalšie kolo mierne posunuté
  const col = k % cols, row = Math.floor(k / cols);
  const u = Math.min(0.92, 0.12 + (col + 0.5) * (0.76 / cols) + shift);
  const v = Math.min(0.92, 0.15 + (row + 0.5) * (0.72 / rows) + shift / 2);
  return quadPoint(quad, u, v);
}

/** Doplní x/y pre zásielky na stole a pred stolom. */
export function assignPoints(items, zones, existingCount = { table: 0, front: 0 }) {
  const counter = { table: existingCount.table || 0, front: existingCount.front || 0 };
  return items.map((it) => {
    if (it.location !== 'table' && it.location !== 'front') return { ...it, x: null, y: null };
    const q = zones?.groups?.[it.location]?.quad;
    if (!q) return { ...it, x: 0.5, y: 0.5 };
    const [x, y] = gridPoint(q, counter[it.location]++);
    return { ...it, x, y };
  });
}
