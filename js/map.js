// Mapa pracoviska: fotka (alebo schéma), zóny a sektory, body zásielok.
// Súradnice bodov sú 0..1 voči fotke → po zmene veľkosti okna, otočení mobilu
// alebo zoome sa vždy prepočítajú cez aktuálny getBoundingClientRect().
import { allSectors, centroid, displayPoint, AREA_LABELS, SCHEMATIC_SIZE, clamp01, pointInPoly, isAxisRect } from './geometry.js';
import { SHELF_GROUPS } from './config.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const TAP_SLOP = 7;
const MIN_S = 1, MAX_S = 8;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids) if (k) e.append(k);
  return e;
}
function svg(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  return e;
}

const MIN_SIZE = 0.03;
/** Zmena veľkosti obdĺžnika rohom (0 ľavý horný … 3 ľavý dolný) alebo okrajom (0 horný, 1 pravý, 2 dolný, 3 ľavý). */
export function resizeRect(orig, kind, idx, [px, py]) {
  let x0 = orig[0][0], y0 = orig[0][1], x1 = orig[2][0], y1 = orig[2][1];
  px = clamp01(px); py = clamp01(py);
  const left = kind === 'rcorner' ? idx === 0 || idx === 3 : idx === 3;
  const right = kind === 'rcorner' ? idx === 1 || idx === 2 : idx === 1;
  const top = kind === 'rcorner' ? idx === 0 || idx === 1 : idx === 0;
  const bottom = kind === 'rcorner' ? idx === 2 || idx === 3 : idx === 2;
  if (left) x0 = Math.min(px, x1 - MIN_SIZE);
  if (right) x1 = Math.max(px, x0 + MIN_SIZE);
  if (top) y0 = Math.min(py, y1 - MIN_SIZE);
  if (bottom) y1 = Math.max(py, y0 + MIN_SIZE);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export class MapView {
  constructor(root, handlers = {}) {
    this.root = root;
    this.h = handlers;
    this.s = 1; this.tx = 0; this.ty = 0;
    this.baseW = 1; this.baseH = 1;
    this.aspect = SCHEMATIC_SIZE.width / SCHEMATIC_SIZE.height;
    this.mode = 'view';
    this.data = { parcels: [], zones: null, photoUrl: null, selected: null, found: null };
    this.preview = null;
    this.calib = null; this.activeGroup = null;
    this.pointers = new Map();
    this.build();
    new ResizeObserver(() => this.layout()).observe(this.viewport);
  }

  build() {
    this.viewport = el('div', { class: 'map-viewport', tabindex: '0', 'aria-label': 'Mapa pracoviska. Kolieskom alebo dvoma prstami priblížiš.' });
    this.stage = el('div', { class: 'map-stage' });
    this.bg = el('img', { class: 'map-photo', alt: 'Fotka pracoviska', draggable: 'false' });
    this.bg.hidden = true;
    this.schematic = svg('svg', { class: 'map-schematic', viewBox: `0 0 ${SCHEMATIC_SIZE.width} ${SCHEMATIC_SIZE.height}`, preserveAspectRatio: 'none' });
    this.overlay = svg('svg', { class: 'map-overlay', preserveAspectRatio: 'none' });
    this.markers = el('div', { class: 'map-markers' });
    this.stage.append(this.schematic, this.bg, this.overlay, this.markers);
    this.viewport.append(this.stage);
    this.root.append(this.viewport);
    this.bg.addEventListener('load', () => {
      this.aspect = this.bg.naturalWidth / this.bg.naturalHeight || this.aspect;
      this.layout(true);
    });

    const v = this.viewport;
    v.addEventListener('pointerdown', (e) => this.onDown(e));
    v.addEventListener('pointermove', (e) => this.onMove(e));
    v.addEventListener('pointerup', (e) => this.onUp(e));
    v.addEventListener('pointercancel', (e) => this.onUp(e, true));
    v.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    v.addEventListener('contextmenu', (e) => e.preventDefault());
    v.addEventListener('dblclick', (e) => { if (this.mode === 'view') this.zoomAt(e.clientX, e.clientY, this.s * 1.8, true); });
    v.addEventListener('keydown', (e) => {
      if (e.key === '+' || e.key === '=') this.zoomBy(1.4);
      else if (e.key === '-') this.zoomBy(1 / 1.4);
      else if (e.key === '0') this.fit();
      else if (e.key.startsWith('Arrow')) {
        const d = 40; this.tx += e.key === 'ArrowLeft' ? d : e.key === 'ArrowRight' ? -d : 0;
        this.ty += e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0; this.apply(); e.preventDefault();
      }
    });
  }

  // ---------------------------------------------------------------- dáta
  setData(patch) {
    const photoChanged = 'photoUrl' in patch && patch.photoUrl !== this.data.photoUrl;
    Object.assign(this.data, patch);
    if (photoChanged) {
      if (this.data.photoUrl) { this.bg.src = this.data.photoUrl; }
      else { this.bg.removeAttribute('src'); this.aspect = SCHEMATIC_SIZE.width / SCHEMATIC_SIZE.height; this.layout(true); }
      this.applyPhotoVisibility();
    }
    this.render();
  }

  setMode(mode, opts = {}) {
    this.mode = mode;
    this.viewport.dataset.mode = mode;
    this.preview = null;
    if (mode === 'calibrate') { this.calib = structuredClone(opts.zones); this.activeGroup = opts.active || 'A'; }
    else { this.calib = null; }
    this.render();
  }

  /** Fotku možno skryť – zostanú iba zóny na čistom podklade (rozmery mapy sa nemenia). */
  setPhotoVisible(visible) {
    this.photoHidden = !visible;
    this.applyPhotoVisibility();
    this.render();
  }

  applyPhotoVisibility() {
    const show = Boolean(this.data.photoUrl) && !this.photoHidden;
    if (this.laidOut && show !== this.lastShow) { this.lastShow = show; requestAnimationFrame(() => this.layout(true)); }
    this.lastShow = show;
    this.bg.hidden = !show;
    this.schematic.style.display = show ? 'none' : '';
    this.stage.classList.toggle('zones-only', !show);
  }

  setPreview(p) { this.preview = p; this.renderMarkers(); }
  setActiveGroup(g) { this.activeGroup = g; this.renderOverlay(); }
  getCalibration() { return this.calib; }

  // ---------------------------------------------------------------- rozloženie a transformácia
  layout(resetView = false) {
    const r = this.viewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const prev = { w: this.baseW, h: this.baseH };
    this.vw = r.width; this.vh = r.height;
    // mobil: výšku mapy prispôsobíme tvaru (šírka / pomer strán), max. 62 % obrazovky
    const wantH = Math.round(Math.min(Math.max(200, r.width / this.aspect + 12), window.innerHeight * 0.62));
    if (this.root.style.getPropertyValue('--map-h') !== `${wantH}px`) this.root.style.setProperty('--map-h', `${wantH}px`);
    if (this.photoShown()) {
      this.baseW = Math.min(r.width, r.height * this.aspect);
      this.baseH = this.baseW / this.aspect;
    } else {
      // kreslená mapa vyplní celý panel (body sú v 0..1, takže sedia pri akomkoľvek pomere strán)
      this.baseW = r.width; this.baseH = r.height;
    }
    this.stage.style.width = `${this.baseW}px`;
    this.stage.style.height = `${this.baseH}px`;
    this.overlay.setAttribute('viewBox', `0 0 ${this.baseW} ${this.baseH}`);
    if (resetView || !this.laidOut || this.s === 1) { this.fit(false); this.laidOut = true; }   // nepriblížená mapa sa vždy vycentruje
    else {
      // zachováme rovnaký výrez po zmene veľkosti
      const k = this.baseW / prev.w || 1;
      this.tx *= k; this.ty *= k; this.clamp(); this.apply();
    }
    this.render();
  }

  fit(animate = true) {
    this.s = 1;
    this.tx = (this.vw - this.baseW) / 2;
    this.ty = (this.vh - this.baseH) / 2;
    this.apply(animate);
  }

  clamp() {
    const w = this.baseW * this.s, h = this.baseH * this.s;
    // mapa nikdy neujde z panela: nepriblížená stojí, priblížená sa posúva len po okraje
    if (w <= this.vw) this.tx = (this.vw - w) / 2;
    else this.tx = Math.min(Math.max(this.tx, this.vw - w - (this.padRight || 0)), 0);   // rezerva vedľa karty výsledku
    if (h <= this.vh) this.ty = (this.vh - h) / 2;
    else this.ty = Math.min(Math.max(this.ty, this.vh - h - (this.padBottom || 0)), 0);   // rezerva pod kartou výsledku
  }

  apply(animate = false) {
    this.stage.classList.toggle('animate', Boolean(animate));
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.s})`;
    // počas pohybu GPU vrstva (plynulé), po zastavení sa mapa prekreslí ostro v novej mierke
    this.stage.classList.add('moving');
    clearTimeout(this.mvT); this.mvT = setTimeout(() => this.stage.classList.remove('moving'), animate ? 520 : 160);
    this.stage.style.setProperty('--inv', String(1 / this.s));
    this.overlay.style.setProperty('--inv', String(1 / this.s));
    if (this.h.onZoom) this.h.onZoom(this.s);
    if (animate) { clearTimeout(this.animT); this.animT = setTimeout(() => this.stage.classList.remove('animate'), 480); }
  }

  zoomAt(cx, cy, newS, animate = false) {
    const r = this.viewport.getBoundingClientRect();
    const px = cx - r.left, py = cy - r.top;
    const s2 = Math.min(MAX_S, Math.max(MIN_S, newS));
    const wx = (px - this.tx) / this.s, wy = (py - this.ty) / this.s;
    this.tx = px - wx * s2; this.ty = py - wy * s2; this.s = s2;
    if (s2 === 1) { this.fit(animate); return; }
    this.clamp(); this.apply(animate);
  }
  zoomBy(f) { const r = this.viewport.getBoundingClientRect(); this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, this.s * f, true); }

  /** Priblíži a vycentruje bod (0..1). */
  focusOn([x, y], scale = 2.6, { padBottom = 0, padRight = 0 } = {}) {
    this.padBottom = padBottom;
    this.padRight = padRight;
    this.s = Math.min(MAX_S, Math.max(MIN_S, scale));
    this.tx = (this.vw - padRight) / 2 - x * this.baseW * this.s;
    this.ty = (this.vh - padBottom) / 2 - y * this.baseH * this.s;
    this.clamp(); this.apply(true);
  }

  /** Klient (px) → súradnice 0..1 voči fotke. Spoľahlivé pri akomkoľvek zoome/veľkosti. */
  toNorm(cx, cy) {
    const r = this.stage.getBoundingClientRect();
    return [clamp01((cx - r.left) / r.width), clamp01((cy - r.top) / r.height)];
  }
  insideStage(cx, cy) {
    const r = this.stage.getBoundingClientRect();
    return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
  }

  // ---------------------------------------------------------------- ovládanie ukazovateľom
  onDown(e) {
    if (e.button !== undefined && e.button > 0) return;
    this.viewport.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), target: e.target });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: this.s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      this.drag = null; this.panning = false; this.tapCancelled = true;
      return;
    }
    this.tapCancelled = false;
    this.panning = false;
    this.drag = null;
    const target = e.target.closest?.('[data-drag]');
    // podržanie balíka na stole / pred stolom (myšou aj prstom) → presun potiahnutím
    clearTimeout(this.holdT);
    const holdEl = this.mode === 'view' && !target ? e.target.closest?.('[data-hold]') : null;
    if (holdEl) {
      const pid = e.pointerId;
      this.holdT = setTimeout(() => {
        if (!this.pointers.has(pid) || this.tapCancelled || this.pointers.size !== 1) return;
        this.drag = { kind: 'parcel', number: holdEl.dataset.hold, el: holdEl, moved: false, held: true };
        this.tapCancelled = true;
        holdEl.classList.add('lifted');
        try { navigator.vibrate?.(25); } catch { /* nevadí */ }
      }, 380);
    }
    // presúvať sa dá IBA vybraná zásielka na stole / pred stolom → iná sa nechtiac nevyberie
    if (this.mode === 'view' && target?.dataset.drag === 'parcel') {
      this.drag = { kind: 'parcel', number: target.dataset.number, el: target, moved: false };
    } else if (this.mode === 'place' && target?.dataset.drag === 'preview') {
      this.drag = { kind: 'preview', el: target, moved: false };
    } else if (this.mode === 'calibrate') {
      // úchyt hľadáme podľa vzdialenosti (nie podľa cieľa udalosti) – dotyk prstom býva nepresný
      const hit = this.calibHit(e.clientX, e.clientY);
      if (hit) {
        this.drag = { ...hit, start: this.toNorm(e.clientX, e.clientY), orig: structuredClone(this.calib.groups[hit.group].quad), moved: false };
        this.viewport.classList.add('calib-dragging');
      }
    }
  }

  /** Úchyty aktívnej zóny v súradniciach 0..1 – rovnaké ako vykreslené. */
  calibHandles(name) {
    const q = this.calib.groups[name].quad;
    if (!SHELF_GROUPS[name] && isAxisRect(q)) {
      const [x0, y0] = q[0], [x1, y1] = q[2];
      return [
        ...[[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p, i) => ({ p, kind: 'rcorner', corner: i })),
        ...[[(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0, (y0 + y1) / 2]].map((p, i) => ({ p, kind: 'redge', corner: i })),
      ];
    }
    return q.map((p, i) => ({ p, kind: 'corner', corner: i }));
  }

  calibHit(cx, cy) {
    const g = this.activeGroup;
    if (!this.calib?.groups[g]) return null;
    const r = this.stage.getBoundingClientRect();
    // pri malej zóne zmenšíme dosah úchytov, aby sa dala chytiť aj stredom na presun
    const q = this.calib.groups[g].quad;
    const qx = q.map((p) => p[0] * r.width), qy = q.map((p) => p[1] * r.height);
    const minSide = Math.min(Math.max(...qx) - Math.min(...qx), Math.max(...qy) - Math.min(...qy));
    let best = null, bestD = Math.max(14, Math.min(30, minSide * 0.3));   // px
    for (const h of this.calibHandles(g)) {
      const d = Math.hypot(r.left + h.p[0] * r.width - cx, r.top + h.p[1] * r.height - cy);
      if (d < bestD) { bestD = d; best = h; }
    }
    if (best) return { kind: best.kind, corner: best.corner, group: g };
    if (pointInPoly(this.toNorm(cx, cy), this.calib.groups[g].quad)) return { kind: 'quad', corner: -1, group: g };
    return null;
  }

  onMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > TAP_SLOP) { this.tapCancelled = true; if (!this.drag) clearTimeout(this.holdT); }

    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      this.tx += cx - this.pinch.cx; this.ty += cy - this.pinch.cy;
      this.pinch.cx = cx; this.pinch.cy = cy;
      this.zoomAt(cx, cy, this.pinch.s * (d / this.pinch.d));
      return;
    }
    if (this.drag && this.tapCancelled) {
      const n = this.toNorm(e.clientX, e.clientY);
      this.drag.moved = true;
      if (this.drag.kind === 'parcel' || this.drag.kind === 'preview') {
        this.drag.el.style.left = `${n[0] * 100}%`;
        this.drag.el.style.top = `${n[1] * 100}%`;
        this.drag.el.classList.add('dragging');
        this.h.onDragHint?.(n);
      } else if (this.drag.kind === 'corner') {
        this.calib.groups[this.drag.group].quad[this.drag.corner] = n;
        this.renderOverlay();
      } else if (this.drag.kind === 'rcorner' || this.drag.kind === 'redge') {
        this.calib.groups[this.drag.group].quad = resizeRect(this.drag.orig, this.drag.kind, this.drag.corner, n);
        this.renderOverlay();
      } else if (this.drag.kind === 'quad') {
        let ddx = n[0] - this.drag.start[0], ddy = n[1] - this.drag.start[1];
        const xs = this.drag.orig.map((p) => p[0]), ys = this.drag.orig.map((p) => p[1]);
        ddx = Math.min(Math.max(ddx, -Math.min(...xs)), 1 - Math.max(...xs));
        ddy = Math.min(Math.max(ddy, -Math.min(...ys)), 1 - Math.max(...ys));
        this.calib.groups[this.drag.group].quad = this.drag.orig.map(([x, y]) => [x + ddx, y + ddy]);
        this.renderOverlay();
      }
      return;
    }
    if (this.tapCancelled && this.pointers.size === 1) {
      this.panning = true;
      this.tx += dx; this.ty += dy; this.clamp(); this.apply();
    }
  }

  onUp(e, cancelled = false) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    clearTimeout(this.holdT);
    if (this.drag?.held) this.drag.el.classList.remove('lifted');
    if (this.drag?.held && !this.drag.moved) { this.drag = null; return; }
    if (this.pointers.size < 2) this.pinch = null;
    if (!p) return;
    const wasTap = !cancelled && !this.tapCancelled && performance.now() - p.t < 700 && this.pointers.size === 0;
    const drag = this.drag;
    this.drag = null;
    this.viewport.classList.remove('calib-dragging');

    if (drag?.moved && !cancelled) {
      const n = this.toNorm(e.clientX, e.clientY);
      if (drag.kind === 'parcel') { drag.el.classList.remove('dragging'); this.h.onMove?.(drag.number, n); }
      else if (drag.kind === 'preview') { drag.el.classList.remove('dragging'); this.h.onPlace?.(n); }
      else if (['corner', 'quad', 'rcorner', 'redge'].includes(drag.kind)) this.h.onCalibrate?.(this.calib);
      return;
    }
    if (drag && cancelled) { this.renderMarkers(); return; }
    if (!wasTap) return;

    // pri pointer capture je e.target celý viewport → použijeme pôvodný cieľ stlačenia
    const markerEl = p.target?.closest?.('.marker');
    if (this.mode === 'place') {
      if (this.insideStage(e.clientX, e.clientY)) this.h.onPlace?.(this.toNorm(e.clientX, e.clientY));
    } else if (this.mode === 'view') {
      if (markerEl?.dataset.numbers) this.h.onSelect?.(markerEl.dataset.numbers.split(','), markerEl.dataset.key);
    } else if (this.mode === 'calibrate') {
      const n = this.toNorm(e.clientX, e.clientY);
      const hit = Object.entries(this.calib.groups).find(([, g]) => pointInPoly(n, g.quad));
      if (hit) { this.activeGroup = hit[0]; this.h.onActiveGroup?.(hit[0]); this.renderOverlay(); }
    }
  }

  onWheel(e) {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
    this.zoomAt(e.clientX, e.clientY, this.s * f);
  }

  // ---------------------------------------------------------------- vykresľovanie
  render() {
    this.renderSchematic();
    this.renderOverlay();
    this.renderMarkers();
  }

  zonesForDraw() { return this.calib || this.data.zones; }

  renderSchematic() {
    if (this.data.photoUrl && !this.photoHidden) return;
    const z = this.zonesForDraw();
    if (!z) return;
    const W = SCHEMATIC_SIZE.width, H = SCHEMATIC_SIZE.height;
    const g = this.schematic;
    g.replaceChildren();
    g.append(svg('rect', { x: 0, y: 0, width: W, height: H, class: 'sch-floor' }));
    for (let x = 0; x <= W; x += 80) g.append(svg('line', { x1: x, y1: 0, x2: x, y2: H, class: 'sch-grid' }));
    for (let y = 0; y <= H; y += 80) g.append(svg('line', { x1: 0, y1: y, x2: W, y2: y, class: 'sch-grid' }));
    const poly = (q, cls) => svg('polygon', { points: q.map(([x, y]) => `${x * W},${y * H}`).join(' '), class: cls });
    for (const [k, grp] of Object.entries(z.groups)) {
      g.append(poly(grp.quad, `sch-block sch-${SHELF_GROUPS[k] ? 'shelf' : k}`));
    }
  }

  renderOverlay() {
    const z = this.zonesForDraw();
    const o = this.overlay;
    o.replaceChildren();
    if (!z) return;
    const W = this.baseW, H = this.baseH;
    const pts = (q) => q.map(([x, y]) => `${x * W},${y * H}`).join(' ');
    // vodorovný obdĺžnik → zaoblená „dlaždica“ s malou medzerou; inak mnohouholník
    const shape = (q, cls, inset = 0, radius = 6) => {
      if (!isAxisRect(q)) return svg('polygon', { points: pts(q), class: cls });
      const x = q[0][0] * W + inset, y = q[0][1] * H + inset;
      const w = Math.max(1, (q[1][0] - q[0][0]) * W - 2 * inset), h = Math.max(1, (q[3][1] - q[0][1]) * H - 2 * inset);
      return svg('rect', { x, y, width: w, height: h, rx: Math.min(radius, w / 4, h / 4), class: cls });
    };
    const counts = {};
    for (const p of this.data.parcels) {
      const k = p.location === 'shelf' ? p.sector : p.location;
      counts[k] = (counts[k] || 0) + 1;
    }
    const selSector = this.data.found?.location === 'shelf' ? this.data.found.sector : null;
    const selArea = this.data.found && this.data.found.location !== 'shelf' ? this.data.found.location : null;

    if (!this.photoShown()) {
      this.renderScene(o, z, W, H, selSector, selArea);
      this.renderCalib(o, W, H, pts);
      return;
    }

    for (const [name, grp] of Object.entries(z.groups)) {
      if (SHELF_GROUPS[name]) continue;
      const c = centroid(grp.quad);
      o.append(shape(grp.quad, `zone zone-${name}${selArea === name ? ' is-found' : ''}${isAxisRect(grp.quad) ? ' boxed' : ''}`, 0, 12));
      const ly = grp.quad[0][1] * H + (name === 'table' ? 24 : 16);
      const label = svg('text', { x: c[0] * W, y: ly, class: `zone-label zone-label-${name}`, 'text-anchor': 'middle', 'dominant-baseline': null });
      if (name === 'front') {
        // úzky pás → dva riadky
        ['Pred', 'stolom'].forEach((t, i) => { const ts = svg('tspan', { x: c[0] * W, dy: i ? '1.1em' : 0 }); ts.textContent = t; label.append(ts); });
      } else label.textContent = AREA_LABELS[name];
      if (name !== 'allegro') o.append(label);
      else {
        const al = svg('text', { x: c[0] * W, y: c[1] * H, class: 'zone-label zone-label-allegro', 'text-anchor': 'middle', 'dominant-baseline': 'middle' });
        al.textContent = 'Allegro';
        o.append(al);
      }
    }
    for (const s of allSectors(z)) {
      const c = centroid(s.poly);
      const has = counts[s.sector] || 0;
      o.append(shape(s.poly, `sector${has ? ' has' : ''}${selSector === s.sector ? ' is-found' : ''}${isAxisRect(s.poly) ? ' boxed' : ''}`, 2, 7));
      const t = svg('text', { x: c[0] * W, y: c[1] * H, class: 'sector-label', 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      t.textContent = s.sector;
      o.append(t);
    }

    this.renderCalib(o, W, H, pts);
  }

  photoShown() { return Boolean(this.data.photoUrl) && !this.photoHidden; }

  /** Kreslená scéna (bez fotky): steny s policami a balíkmi, stôl, priestor pred stolom, krabica Allegro. */
  renderScene(o, z, W, H, selSector, selArea) {
    const defs = svg('defs');
    defs.innerHTML = `
      <pattern id="rg-wood" width="34" height="34" patternUnits="userSpaceOnUse" patternTransform="rotate(8)">
        <rect width="34" height="34" class="sc-wood"/><rect width="34" height="2" y="12" class="sc-wood-grain"/><rect width="34" height="1.5" y="27" class="sc-wood-grain"/>
      </pattern>
      <pattern id="rg-tiles" width="26" height="26" patternUnits="userSpaceOnUse">
        <rect width="26" height="26" class="sc-tile"/><path d="M26 0H0V26" class="sc-tile-line"/>
      </pattern>
      <filter id="rg-shadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#000" flood-opacity=".45"/></filter>
      <filter id="rg-glow" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="0" stdDeviation="5" flood-color="#FFC21A" flood-opacity=".9"/></filter>`;
    o.append(defs);
    const box = (q) => {
      const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
      return { x: Math.min(...xs) * W, y: Math.min(...ys) * H, w: (Math.max(...xs) - Math.min(...xs)) * W, h: (Math.max(...ys) - Math.min(...ys)) * H };
    };
    const rect = (b, cls, r = 8, extra = {}) => svg('rect', { x: b.x, y: b.y, width: Math.max(1, b.w), height: Math.max(1, b.h), rx: Math.max(0, Math.min(r, b.w / 3, b.h / 3)), class: cls, ...extra });
    const text = (x, y, t, cls, anchor = 'start') => { const e = svg('text', { x, y, class: cls, 'text-anchor': anchor }); e.textContent = t; return e; };
    const groups = z.groups;
    const shelfNames = Object.keys(groups).filter((k) => SHELF_GROUPS[k] && groups[k]?.quad);

    // steny – každá polica má vlastné pozadie; nad najvyššou policou vľavo / vpravo názov steny
    const pad = Math.max(6, Math.min(12, W * 0.007));
    const top = { left: null, right: null };
    for (const k of shelfNames) {
      const b = box(groups[k].quad);
      o.append(rect({ x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad + 6 }, 'sc-wall', 12));
      const side = centroid(groups[k].quad)[0] < 0.5 ? 'left' : 'right';
      if (!top[side] || b.y < top[side].y) top[side] = b;
    }
    for (const [side, b] of Object.entries(top)) if (b && b.y - pad > 14) o.append(text(b.x - pad + 2, b.y - pad - 5, side === 'left' ? 'ĽAVÁ STENA' : 'PRAVÁ STENA', 'sc-wall-label'));

    // police: dlaždice sektorov + doska + konzoly
    const byKey = {};
    for (const p of this.data.parcels) {
      if (p.location !== 'shelf') continue;
      (byKey[p.sector] ||= []).push(p);
    }
    for (const k of shelfNames) {
      const gb = box(groups[k].quad);
      const plankH = Math.max(5, Math.min(9, gb.h * 0.09));
      o.append(rect({ x: gb.x - 2, y: gb.y + gb.h - plankH / 2, w: gb.w + 4, h: plankH }, 'sc-plank', 2, { filter: 'url(#rg-shadow)' }));
      for (const bx of [gb.x + gb.w * 0.12, gb.x + gb.w * 0.88 - 5]) o.append(rect({ x: bx, y: gb.y + gb.h + plankH / 2, w: 5, h: plankH * 1.3 }, 'sc-bracket', 1));
    }
    for (const s of allSectors(z)) {
      const b = box(s.poly);
      const inset = Math.min(4, b.w * 0.05);
      const t = { x: b.x + inset, y: b.y + inset, w: b.w - 2 * inset, h: b.h - 2 * inset - 4 };
      const list = byKey[s.sector] || [];
      const found = selSector === s.sector;
      o.append(rect(t, `sector sc-sector${list.length ? ' has' : ''}${found ? ' is-found' : ''}`, 7, found ? { filter: 'url(#rg-glow)' } : {}));
      o.append(text(t.x + 5, t.y + 13, s.sector, 'sc-sector-label'));
      // balíky v sektore – krabice a sáčky odspodu
      const f = Math.max(0.55, Math.min(1.25, t.h / 56));
      const bw = 17 * f, bh = 12 * f, gap = 2 * f;
      const perRow = Math.max(1, Math.floor((t.w - 6) / (bw + gap)));
      const maxShow = perRow * Math.max(1, Math.floor((t.h - 18) / (bh + gap)));
      const shown = list.slice(0, list.length > maxShow ? maxShow - 1 : maxShow);
      shown.forEach((p, i) => {
        const row = Math.floor(i / perRow), col = i % perRow;
        const inRow = Math.min(perRow, shown.length - row * perRow);
        const rowW = inRow * (bw + gap) - gap;
        const gx = t.x + (t.w - rowW) / 2 + col * (bw + gap);
        const gy = t.y + t.h - 3 - (row + 1) * (bh + gap) + gap;
        const bag = p.package_type === 'bag';
        o.append(svg('rect', { x: gx, y: bag ? gy + bh * 0.3 : gy, width: bw, height: bag ? bh * 0.7 : bh, rx: bag ? 3 * f : 1.5 * f, class: bag ? 'sc-bag' : 'sc-box' }));
        if (!bag) o.append(svg('rect', { x: gx + bw / 2 - 1.2 * f, y: gy, width: 2.4 * f, height: bh, class: 'sc-tape' }));
      });
      if (list.length > shown.length) o.append(text(t.x + t.w - 5, t.y + 13, `+${list.length - shown.length}`, 'sc-more', 'end'));
    }

    // stôl, priestor pred stolom, Allegro
    if (groups.table?.quad) {
      const b = box(groups.table.quad);
      o.append(rect(b, `sc-table${selArea === 'table' ? ' is-found' : ''}`, 12, { fill: 'url(#rg-wood)', filter: 'url(#rg-shadow)' }));
      o.append(text(b.x + 10, b.y + 18, 'STÔL', 'sc-area-label'));
    }
    if (groups.front?.quad) {
      const b = box(groups.front.quad);
      o.append(rect(b, `sc-front${selArea === 'front' ? ' is-found' : ''}`, 10, { fill: 'url(#rg-tiles)' }));
      const lbl = text(b.x + 8, b.y + 16, b.w < 120 ? 'PRED' : 'PRED STOLOM', 'sc-area-label front');
      o.append(lbl);
      if (b.w < 120) o.append(text(b.x + 8, b.y + 29, 'STOLOM', 'sc-area-label front'));
    }
    if (groups.allegro?.quad) {
      const b = box(groups.allegro.quad);
      const n = this.data.parcels.filter((p) => p.location === 'allegro').length;
      const s = Math.min(b.w / 104, (b.h - 18) / 86);
      const g = svg('g', { transform: `translate(${b.x + (b.w - 104 * s) / 2},${b.y + 16}) scale(${s})`, class: `sc-allegro${selArea === 'allegro' ? ' is-found' : ''}`, filter: selArea === 'allegro' ? 'url(#rg-glow)' : 'url(#rg-shadow)' });
      g.innerHTML = '<path d="M14 30h76v50H14z" class="sc-ab-front"/><path d="M14 30 2 14h76l12 16z" class="sc-ab-flap"/><path d="M90 30 102 14H26" class="sc-ab-edge"/><rect x="30" y="44" width="44" height="20" rx="4" fill="#FF5A00"/><text x="52" y="58" text-anchor="middle" class="sc-ab-text">allegro</text>';
      o.append(g);
      o.append(text(b.x + b.w / 2, b.y + 11, n ? `ALLEGRO · ${n}` : 'ALLEGRO', 'sc-area-label allegro', 'middle'));
    }
  }

  renderCalib(o, W, H, pts) {
    if (this.mode === 'calibrate' && this.calib) {
      for (const [name, grp] of Object.entries(this.calib.groups)) {
        const active = name === this.activeGroup;
        o.append(svg('polygon', { points: pts(grp.quad), class: `calib-quad${active ? ' active' : ''}`, 'data-drag': active ? 'quad' : null, 'data-group': name }));
        if (!active) continue;
        const rectMode = !SHELF_GROUPS[name] && isAxisRect(grp.quad);
        const handle = (cx, cy, drag, idx, cls = '') => {
          // neviditeľný väčší kruh = pohodlné chytenie prstom, viditeľný menší úchyt
          o.append(svg('circle', { cx, cy, r: 24 / this.s, class: 'calib-hit', 'data-drag': drag, 'data-group': name, 'data-corner': idx }));
          o.append(svg('circle', { cx, cy, r: 10 / this.s, class: `calib-handle ${cls}`, 'data-drag': drag, 'data-group': name, 'data-corner': idx }));
        };
        if (rectMode) {
          const [[x0, y0], [x1], [, y1]] = [grp.quad[0], grp.quad[1], grp.quad[2]];
          [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].forEach(([x, y], i) => handle(x * W, y * H, 'rcorner', i));
          [[(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0, (y0 + y1) / 2]]
            .forEach(([x, y], i) => handle(x * W, y * H, 'redge', i, 'edge'));
        } else {
          grp.quad.forEach(([x, y], i) => handle(x * W, y * H, 'corner', i));
        }
      }
    }
  }

  renderMarkers() {
    const m = this.markers;
    m.replaceChildren();
    const z = this.data.zones;
    if (!z || this.mode === 'calibrate') return;
    const groups = new Map();
    for (const p of this.data.parcels) {
      const key = p.location === 'shelf' ? `s:${p.sector}` : p.location === 'allegro' ? 'allegro' : `p:${p.tracking_number}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const sel = this.data.selected;
    const found = this.data.found?.tracking_number;
    for (const [key, list] of groups) {
      const p0 = list[0];
      const [x, y] = displayPoint(p0, z);
      const isSel = list.some((p) => p.tracking_number === sel);
      const isFound = list.some((p) => p.tracking_number === found);
      const single = list.length === 1;
      const draggable = this.mode === 'view' && single && isSel && (p0.location === 'table' || p0.location === 'front');
      const floor = single && (p0.location === 'table' || p0.location === 'front');
      const label = floor && p0.slot ? String(p0.slot) : p0.location === 'shelf' || p0.location === 'allegro' ? String(list.length) : p0.tracking_number.slice(-4);
      let rot = 0;
      if (floor) { for (const ch of p0.tracking_number) rot = (rot * 31 + ch.charCodeAt(0)) % 997; rot = (rot % 13) - 6; }
      const b = el('button', {
        class: `marker loc-${p0.location}${isSel ? ' selected' : ''}${isFound ? ' found' : ''}${single ? '' : ' cluster'}${list.some((p) => p._pending) ? ' pending' : ''}${single && p0.package_type === 'bag' ? ' bag' : ''}${draggable ? ' draggable' : ''}${floor ? ` parcel size-${p0.size || 'm'}${p0.slot ? ' has-slot' : ''}` : ''}${list.some((p) => this.h.isExpired?.(p)) ? ' expired' : ''}`,
        type: 'button',
        style: `left:${x * 100}%;top:${y * 100}%${floor ? `;--rot:${rot}deg` : ''}`,
        'data-numbers': list.map((p) => p.tracking_number).join(','),
        'data-key': key,
        'data-drag': draggable ? 'parcel' : null,
        'data-hold': floor && !draggable && this.mode === 'view' ? p0.tracking_number : null,
        'data-number': draggable ? p0.tracking_number : null,
        'aria-label': single ? `Zásielka ${p0.tracking_number}` : `${list.length} zásielky v ${p0.location === 'allegro' ? 'Allegro polici' : p0.sector}`,
        tabindex: this.mode === 'view' ? '0' : '-1',
      }, el('span', { class: 'marker-dot' }, el('span', { class: 'marker-text', text: label })));
      if (isFound) b.append(el('span', { class: 'marker-ring', 'aria-hidden': 'true' }));
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.h.onSelect?.(list.map((p) => p.tracking_number), key); } });
      m.append(b);
    }
    if (this.preview && this.mode === 'place') {
      const [x, y] = this.preview.point;
      m.append(el('div', {
        class: `marker preview loc-${this.preview.location}`, style: `left:${x * 100}%;top:${y * 100}%`,
        'data-drag': this.preview.location === 'table' || this.preview.location === 'front' ? 'preview' : null,
      }, el('span', { class: 'marker-dot' }, el('span', { class: 'marker-text', text: this.preview.label || '' }))));
    }
  }
}
