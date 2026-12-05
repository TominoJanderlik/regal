// Čiarový kód Code 128 ako SVG – štítky políc a štítky zásielok. Bez externých knižníc.
// Písmená v sade B, dlhšie skupiny číslic v sade C (2 číslice v jednom znaku) – kód je kratší.
const PATTERNS = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
const START_B = 104, START_C = 105, CODE_B = 100, CODE_C = 99, STOP = 106;

/** Hodnoty znakov Code 128 (so štartom, bez kontrolného súčtu a stopu). */
export function code128Codes(text) {
  const run = (k) => { let j = k; while (j < text.length && text[j] >= '0' && text[j] <= '9') j++; return j - k; };
  const first = run(0);
  let set = first >= 4 && first % 2 === 0 ? 'C' : 'B';
  const codes = [set === 'C' ? START_C : START_B];
  for (let i = 0; i < text.length;) {
    const r = run(i);
    if (set === 'C') {
      if (r >= 2) { codes.push(Number(text.slice(i, i + 2))); i += 2; continue; }
      codes.push(CODE_B); set = 'B';
    }
    if (r >= 4) {                                   // skupina číslic → sada C (nepárny počet: prvú číslicu ešte v B)
      if (r % 2 === 1) { codes.push(text.charCodeAt(i) - 32); i++; }
      codes.push(CODE_C); set = 'C';
      continue;
    }
    const v = text.charCodeAt(i) - 32;
    if (v < 0 || v > 94) throw new Error(`Znak „${text[i]}“ sa nedá zakódovať`);
    codes.push(v); i++;
  }
  return codes;
}

/** Šírky pruhov a medzier (v moduloch), začína pruhom. */
export function code128Widths(text) {
  const codes = code128Codes(text);
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103, STOP);
  return codes.flatMap((c) => PATTERNS[c].split('').map(Number));
}

/**
 * SVG s čiarovým kódom. module = šírka jedného modulu v mm (0.254 mm = 3 body pri 300 dpi).
 * quiet = tichá zóna v moduloch na každej strane.
 */
export function code128Svg(text, { module = 0.254, height = 12, quiet = 10 } = {}) {
  const widths = code128Widths(text);
  const total = widths.reduce((a, b) => a + b, 0) + quiet * 2;
  let x = quiet, rects = '';
  widths.forEach((w, i) => {
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="1"/>`;
    x += w;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${(total * module).toFixed(2)}mm" height="${height}mm" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${total}" height="1" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
