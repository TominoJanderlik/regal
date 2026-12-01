// Čítanie skenera Opticon (OPN-2500 / OPN-2001 v režime zberača) cez Web Serial API v Edge/Chrome.
// Protokol „RBBV“: rámec = opcode, 0x02, dĺžka, [dáta, 0x00], CRC-16 (0xA001, init 0xFFFF, XOR 0xFFFF, big-endian).
// Používané príkazy: 0x01 prebudenie, 0x08 čítanie nastavenia, 0x07 stiahnutie kódov, 0x02 vymazanie (iba na výslovný pokyn).
// Nastavenia skenera sa NIKDY nemenia.

export const OPTICON_VID = 0x065A;
const OP_WAKE = 0x01, OP_CLEAR = 0x02, OP_GET_DATA = 0x07, OP_GET_PARAM = 0x08;
const PARAM_AUTO_CLEAR = 0x0F;
const LINE = { baudRate: 9600, dataBits: 8, parity: 'odd', stopBits: 1, flowControl: 'none', bufferSize: 65536 };

export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;

const CRC_TABLE = (() => {
  const t = [];
  for (let i = 0; i < 256; i++) {
    let crc = 0, b = i;
    for (let k = 0; k < 8; k++) { crc = ((b ^ crc) & 1) ? (crc >>> 1) ^ 0xA001 : crc >>> 1; b >>>= 1; }
    t.push(crc);
  }
  return t;
})();

export function crc16(bytes) {
  let crc = 0xFFFF;
  for (const b of bytes) crc = CRC_TABLE[(b ^ crc) & 0xFF] ^ (crc >>> 8);
  return (~crc) & 0xFFFF;
}

export function buildFrame(opcode, payload = []) {
  const data = [opcode, 0x02, payload.length & 0x1F, ...payload];
  if (payload.length) data.push(0x00);
  const c = crc16(data);
  return new Uint8Array([...data, c >> 8, c & 0xFF]);
}

export function unpackTimestamp(v) {
  const y = 2000 + (v & 0x3F), mo = (v >>> 6) & 0x0F, d = (v >>> 10) & 0x1F, h = (v >>> 15) & 0x1F, mi = (v >>> 20) & 0x3F, s = (v >>> 26) & 0x3F;
  if (!mo || mo > 12 || !d || h > 23 || mi > 59 || s > 59) return null;
  return new Date(y, mo - 1, d, h, mi, s);
}

export class ScannerError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }   // busy | nodevice | timeout | autoclear | unknown | protocol | cancel
}

class ByteReader {
  constructor(port) {
    this.buf = []; this.waiters = []; this.closed = false;
    this.reader = port.readable.getReader();
    this.pump();
  }
  async pump() {
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value?.length) { for (const b of value) this.buf.push(b); this.wake(); }
      }
    } catch { /* zatvorené / odpojené */ }
    this.closed = true; this.wake();
  }
  wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  discard() { this.buf = []; }
  async readExact(n, ms) {
    const end = Date.now() + ms;
    while (this.buf.length < n) {
      const left = end - Date.now();
      if (left <= 0 || this.closed) throw new ScannerError('Skener neodpovedá.', 'timeout');
      await new Promise((r) => { this.waiters.push(r); setTimeout(r, Math.min(left, 250)); });
    }
    return this.buf.splice(0, n);
  }
  async readUpTo(n, ms) {
    const end = Date.now() + ms;
    while (this.buf.length < n && Date.now() < end && !this.closed) await new Promise((r) => { this.waiters.push(r); setTimeout(r, 100); });
    return this.buf.splice(0, Math.min(n, this.buf.length));
  }
  async release() { try { await this.reader.cancel(); } catch {} try { this.reader.releaseLock(); } catch {} }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Otvorené spojenie so skenerom. Vždy treba zavolať close(). */
export class OpnSession {
  constructor(port) { this.port = port; this.rd = null; this.opened = false; }

  /** Otvorí port; ak ho práve drží iný program (Packeta klient), skúša znova. */
  async open({ waitMs = 15000, onWait } = {}) {
    const end = Date.now() + waitMs;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.port.open(LINE);
        this.opened = true;
        break;
      } catch (e) {
        if (e?.name === 'InvalidStateError') { this.opened = true; break; }   // už otvorený v tejto karte
        if (Date.now() >= end) throw new ScannerError('Skener práve používa iný program (Packeta klient). Počkaj chvíľu alebo ho zavri a skús znova.', 'busy');
        onWait?.(attempt);
        await sleep(1500);
      }
    }
    this.rd = new ByteReader(this.port);
  }

  async send(opcode, payload) {
    this.rd.discard();
    const w = this.port.writable.getWriter();
    try { await w.write(buildFrame(opcode, payload)); } finally { w.releaseLock(); }
  }

  async readFrame() {
    const head = await this.rd.readExact(3, 2500);
    const len = head[2] & 0x1F;
    const payload = await this.rd.readExact(len, 2500);
    const pad = len ? await this.rd.readExact(1, 2500) : [];
    const crc = await this.rd.readExact(2, 2500);
    if (crc16([...head, ...payload, ...pad]) !== ((crc[0] << 8) | crc[1])) throw new ScannerError('Skener poslal poškodenú odpoveď.', 'protocol');
    return payload;
  }

  /** Prebudí spojenie (prvý príkaz niekedy zapadne). */
  async wake() {
    const tries = [null, { requestToSend: false }, { requestToSend: true, dataTerminalReady: true }];
    for (const sig of tries) {
      if (sig) { try { await this.port.setSignals(sig); } catch { /* nie všetky ovládače to podporujú */ } }
      await this.send(OP_WAKE);
      try {
        const p = await this.readFrame();
        let id = 0n; for (const b of p.slice(1, 9)) id = (id << 8n) | BigInt(b);
        return { deviceId: id.toString(), firmware: String.fromCharCode(...p.slice(9, 17)).replace(/\0/g, '').trim() };
      } catch (e) { if (e.kind !== 'timeout') throw e; }
    }
    throw new ScannerError('Skener neodpovedá. Je pripojený a nabitý? Vybral si „Opticon USB Code Reader“?', 'timeout');
  }

  /** Skener s „automatickým mazaním po stiahnutí“ by stratil kódy → v tom prípade nesťahujeme. */
  async ensureNoAutoClear() {
    await this.send(OP_GET_PARAM, [PARAM_AUTO_CLEAR]);
    let p;
    try { p = await this.readFrame(); } catch { throw new ScannerError('Nepodarilo sa overiť nastavenie skenera – pre istotu kódy nesťahujem.', 'unknown'); }
    if (p[0] !== PARAM_AUTO_CLEAR) throw new ScannerError('Nepodarilo sa overiť nastavenie skenera – pre istotu kódy nesťahujem.', 'unknown');
    if (p[1] !== 0) throw new ScannerError('Skener má zapnuté automatické mazanie po stiahnutí – kódy nesťahujem, aby o ne Packeta neprišla.', 'autoclear');
  }

  /** Stiahne všetky kódy (nič nemaže). */
  async getScans() {
    await this.send(OP_GET_DATA);
    const head = await this.rd.readExact(10, 8000);
    const body = [...head];
    const scans = [];
    for (;;) {
      const [len] = await this.rd.readExact(1, 5000);
      body.push(len);
      if (len === 0) break;
      if (len < 5) throw new ScannerError('Skener poslal neplatný záznam.', 'protocol');
      const rec = await this.rd.readExact(len, 5000);
      body.push(...rec);
      const ts = ((rec[len - 4] << 24) >>> 0) + (rec[len - 3] << 16) + (rec[len - 2] << 8) + rec[len - 1];
      scans.push({ symbology: rec[0], code: String.fromCharCode(...rec.slice(1, len - 4)), time: unpackTimestamp(ts), ts });
      if (scans.length > 20000) throw new ScannerError('Príliš veľa záznamov.', 'protocol');
    }
    const crc = await this.rd.readUpTo(2, 800);
    const crcOk = crc.length === 2 ? crc16(body) === ((crc[0] << 8) | crc[1]) : null;
    return { scans, crcOk };
  }

  /** Vymaže všetky kódy v skeneri. Volá sa iba po úspešnom uložení a overení obsahu. */
  async clearAll() {
    await this.send(OP_CLEAR);
    // potvrdenie môže prísť neskôr (mazanie pamäte) – výsledok sa aj tak overí novým stiahnutím
    try { await this.rd.readExact(3, 8000); await this.rd.readUpTo(16, 300); } catch { /* overí sa nižšie */ }
    await sleep(300);
    this.rd.discard();
  }

  async close() {
    if (this.rd) await this.rd.release();
    if (this.opened) { try { await this.port.close(); } catch { /* nevadí */ } }
    this.rd = null; this.opened = false;
  }
}

/** Port skenera: najprv už povolený (bez okna), inak výber používateľom. */
export async function pickScannerPort({ ask = true } = {}) {
  const known = (await navigator.serial.getPorts()).filter((p) => p.getInfo?.().usbVendorId === OPTICON_VID);
  if (known.length) return known[0];
  if (!ask) return null;
  try {
    return await navigator.serial.requestPort({ filters: [{ usbVendorId: OPTICON_VID }] });
  } catch (e) {
    if (e?.name === 'NotFoundError') throw new ScannerError('Nevybral si skener.', 'cancel');
    throw new ScannerError(`Skener sa nedá vybrať: ${e.message}`, 'nodevice');
  }
}

/** Stiahne kódy: otvorí, overí, prečíta, zatvorí. */
export async function readScanner({ onStatus } = {}) {
  const port = await pickScannerPort();
  const s = new OpnSession(port);
  try {
    onStatus?.('Pripájam skener…');
    await s.open({ onWait: () => onStatus?.('Skener ešte používa Packeta klient, chvíľu počkám…') });
    const info = await s.wake();
    await s.ensureNoAutoClear();
    onStatus?.('Sťahujem kódy…');
    const data = await s.getScans();
    return { ...data, info, port };
  } finally {
    await s.close();
  }
}

/**
 * Vymaže skener, ale iba ak v ňom je PRESNE to isté, čo sa prečítalo (nič nové nepribudlo).
 * Vracia { cleared: true } alebo { cleared: false, reason }.
 */
export async function clearScannerIfUnchanged(port, expected, { onStatus } = {}) {
  const s = new OpnSession(port);
  try {
    await s.open({ onWait: () => onStatus?.('Skener ešte používa Packeta klient, chvíľu počkám…') });
    await s.wake();
    await s.ensureNoAutoClear();
    const now = await s.getScans();
    const sig = (list) => list.map((x) => `${x.code}|${x.ts}`).join('\n');
    if (sig(now.scans) !== sig(expected)) return { cleared: false, reason: 'V skeneri medzitým pribudli alebo zmizli kódy – nemažem ho.' };
    await s.clearAll();
    const after = await s.getScans();
    if (after.scans.length) return { cleared: false, reason: 'Skener sa nepodarilo vymazať.' };
    return { cleared: true };
  } finally {
    await s.close();
  }
}
